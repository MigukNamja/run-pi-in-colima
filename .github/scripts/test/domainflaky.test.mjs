import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

import { FLAKY_EXIT } from "../suite-solo.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const repoRoot = join(here, "..", "..", "..");
const domainsMjs = join(repoRoot, ".github", "scripts", "domains.mjs");
const git = (dir, args) => {
  const r = spawnSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: dir, encoding: "utf8" });
  assert.equal(r.status, 0, `the fixture's git ${args.join(" ")} failed: ${r.stderr}${r.stdout}`);
};

function runDomains(dir, marker, env = {}) {
  const r = spawnSync(process.execPath, [domainsMjs, "run", "--base", "main", "--root", dir, "--log", join(repoRoot, "tmp", "domainflaky-log")], {
    cwd: repoRoot,
    encoding: "utf8",
    env: { ...process.env, NODE_TEST_CONTEXT: undefined, NODE_V8_COVERAGE: undefined, ...env, DOMAIN_FLAKY_MARKER: marker },
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

function fixtureDir(name) {
  const dir = join(repoRoot, "tmp", `domainflaky-${name}-${process.pid}`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, "test"), { recursive: true });
  writeFileSync(join(dir, "app.mjs"), "export const app = true;\n");
  writeFileSync(
    join(dir, "domains.json"),
    JSON.stringify({
      domains: [{ name: "app", purpose: "fixture", paths: ["app.mjs", "test/"], suite: [{ command: 'node --test "test/*.test.mjs"', tap: true, bite: false }], requires: [] }],
      globalTriggers: [".github"],
      contractSuites: [{ path: "test/pin.test.mjs", because: "a fixture contract pin" }],
    }, null, 2),
  );
  writeFileSync(join(dir, "test", "pin.test.mjs"), `import { test } from "node:test";\ntest("pin", () => {});\n`);
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "base"]);
  writeFileSync(
    join(dir, "test", "once.test.mjs"),
    `import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFile, readFile } from "node:fs/promises";
const marker = process.env.DOMAIN_FLAKY_MARKER;
test("a file that fails here and passes alone", async () => {
  const ran = await readFile(marker, "utf8").catch(() => "");
  await appendFile(marker, "\\n");
  assert.notEqual(ran, "", "the first run of this file is the one it fails on, so the shard log carries a not ok for it");
});
`,
  );
  return dir;
}

test("a domain whose failing file passes alone is FLAKY, not a red run", () => {
  const dir = fixtureDir("flaky");
  const marker = join(repoRoot, "tmp", `domainflaky-marker-${process.pid}`);
  rmSync(marker, { force: true });
  try {
    const run = runDomains(dir, marker);
    assert.match(run.out, new RegExp(`FLAKY app`), `the run answered ${JSON.stringify(run.code)} and never named the domain flaky:\n${run.out}`);
    assert.match(run.out, /# FLAKY: 1 test file/, `the reader's line names the file that failed in the shards and passed alone:\n${run.out}`);
    assert.match(run.out, /1 flaky/, `the summary counts the flaky domain:\n${run.out}`);
    assert.doesNotMatch(run.out, /FAIL app/, `a domain that passed alone still printed a failure:\n${run.out}`);
    assert.equal(run.code, FLAKY_EXIT, `the run exited ${run.code} rather than npm test's flaky code; both runners have to answer the same one:\n${run.out}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(marker, { force: true });
    rmSync(join(repoRoot, "tmp", "domainflaky-log"), { force: true });
  }
});

test("a domain whose failing file fails alone stays a failure", () => {
  const dir = fixtureDir("broken");
  const marker = join(repoRoot, "tmp", `domainflaky-marker-${process.pid}`);
  try {
    writeFileSync(
      join(dir, "test", "once.test.mjs"),
      `import { test } from "node:test";\nimport assert from "node:assert/strict";\ntest("fails every time", () => assert.fail("this file fails alone too"));\n`,
    );
    const run = runDomains(dir, marker);
    assert.match(run.out, /FAIL app/, `the run called a domain flaky whose file fails every time:\n${run.out}`);
    assert.doesNotMatch(run.out, /FLAKY app/, `a file that fails alone was reclassified:\n${run.out}`);
    assert.equal(run.code, 1, `the run exited ${run.code} rather than the failure code a red suite carries:\n${run.out}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(marker, { force: true });
    rmSync(join(repoRoot, "tmp", "domainflaky-log"), { force: true });
  }
});