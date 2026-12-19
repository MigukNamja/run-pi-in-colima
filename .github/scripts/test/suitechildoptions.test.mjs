import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FILETRACE_PATH } from "../suite-telemetry.mjs";
import { OWNER_PATH } from "../suite-owner.mjs";
import { guardHookPath, guardNodeOptions, stallDumpPath, stripFileTrace } from "../suite-guard.mjs";
import { childEnv } from "../domainslib/child.mjs";
import { cleanFixtureEnv } from "../suiteclone.mjs";
import { spawnBackstopMs } from "../../../harness/lib/spawnbackstop.mjs";

const ROOT = join(import.meta.dirname, "..", "..", "..");
const SEAM = join(ROOT, ".github", "scripts", "suite-guard.mjs");
const SHARD = join(ROOT, "scripts", "test-parallel.mjs");
const CLONE = join(ROOT, ".github", "scripts", "suiteclone.mjs");
const PROXY = join(ROOT, "vito", "credential-proxy", "src", "vitoproxy", "vitoproxy-lifecycle.mjs");

const GUARDS = `--require ${guardHookPath()} --require ${stallDumpPath()}`;
const SUITE_COMMAND = 'node --test "test/*.test.mjs"';
const AMBIENT = { NODE_OPTIONS: "--test-reporter=spec --test-reporter-destination=stdout --keep" };

const read = (file) => readFileSync(file, "utf8");

test("the seam renders the whole NODE_OPTIONS string from an injected env, and flag order is contract", () => {
  assert.equal(guardNodeOptions({ env: AMBIENT }), `--keep ${GUARDS}`);
  assert.equal(guardNodeOptions({ env: AMBIENT, reporter: "tap" }), `--keep --test-reporter=tap ${GUARDS}`);
  assert.equal(
    guardNodeOptions({ env: AMBIENT, reporter: "tap", fileTrace: "/tel", owner: true }),
    `--keep --test-reporter=tap ${GUARDS} --require ${FILETRACE_PATH} --require ${OWNER_PATH}`,
  );
  assert.equal(guardNodeOptions({ env: AMBIENT, guards: false }), "--keep");
  assert.equal(guardNodeOptions({ env: AMBIENT, guards: false, stripReporters: false }), AMBIENT.NODE_OPTIONS);
  assert.equal(guardNodeOptions({ env: {} }), GUARDS);
});

test("the domain child strips and pins a reporter only for a tap entry, and guards only a node --test one", () => {
  const env = childEnv(true, SUITE_COMMAND, { ...AMBIENT, CI: "false" });
  assert.equal(env.NODE_OPTIONS, `--keep --test-reporter=tap ${GUARDS}`);
  assert.equal(env.CI, "true");
  const kept = childEnv(false, SUITE_COMMAND, AMBIENT);
  assert.equal(kept.NODE_OPTIONS, `${AMBIENT.NODE_OPTIONS} ${GUARDS}`);
  const plain = childEnv(false, "npm --prefix vito/front-end run typecheck", AMBIENT);
  assert.equal(plain.NODE_OPTIONS, AMBIENT.NODE_OPTIONS);
  assert.ok(!("NODE_OPTIONS" in childEnv(false, "npm run typecheck", {})));
});

test("the shard builder delegates the child env to the seam with trace and owner options, and the seam CLI renders guards alone", () => {
  const shard = read(SHARD);
  assert.match(shard, /suiteChildEnv\(\{ env: withoutSupervisor\(process\.env\), nodeOptions: \{ fileTrace: telemetry, owner: true \} \}\)/);
  assert.doesNotMatch(shard, /withOwner|withFileTrace|NODE_OPTIONS_REPORTER_RE|guardNodeOptions|DO_NOT_TRACK/);
  assert.equal(
    guardNodeOptions({ env: AMBIENT, fileTrace: "/tel", owner: true }),
    `--keep ${GUARDS} --require ${FILETRACE_PATH} --require ${OWNER_PATH}`,
  );
  assert.match(read(SEAM), /env\.NODE_OPTIONS = guardNodeOptions\(\{ env \}\);/);
});

test("suiteclone asks the seam what to strip instead of parsing the rendered string", () => {
  const rendered = `${GUARDS} --require ${FILETRACE_PATH} --require ${OWNER_PATH}`;
  assert.equal(stripFileTrace(rendered), `${GUARDS} --require ${OWNER_PATH}`);
  assert.equal(stripFileTrace(`--no-warnings --require ${FILETRACE_PATH} --require /x/netguard.cjs`), "--no-warnings --require /x/netguard.cjs");
  const env = cleanFixtureEnv({ NODE_OPTIONS: rendered, SUITE_TELEMETRY_DIR: "/outer/tel" });
  assert.equal(env.NODE_OPTIONS, `${GUARDS} --require ${OWNER_PATH}`);
  assert.equal(env.SUITE_TELEMETRY_DIR, undefined);
  assert.doesNotMatch(read(CLONE), /suite-filetrace/);
});

test("the credential proxy keeps its own NODE_OPTIONS composer, outside the seam", () => {
  assert.match(read(PROXY), /NODE_OPTIONS: "--disable-warning=UNDICI-EHPA"/);
  assert.doesNotMatch(read(SEAM), /vitoproxy|credential-proxy|UNDICI-EHPA/);
});

test("the shard env pins DO_NOT_TRACK, so a tool a test invokes cannot emit telemetry", () => {
  const dir = mkdtempSync(join(tmpdir(), "suite-childenv-"));
  try {
    writeFileSync(
      join(dir, "env.test.mjs"),
      `import { test } from "node:test";\nimport assert from "node:assert/strict";\ntest("the suite child carries DO_NOT_TRACK", () => { assert.equal(process.env.DO_NOT_TRACK, "1"); });\n`,
    );
    const r = spawnSync(process.execPath, [SHARD, join(dir, "*.test.mjs")], {
      cwd: dir,
      encoding: "utf8",
      timeout: spawnBackstopMs(),
      env: { ...cleanFixtureEnv(), TMPDIR: tmpdir() },
    });
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});