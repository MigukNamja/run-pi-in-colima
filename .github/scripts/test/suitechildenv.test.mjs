import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RUNNER, fixtureMap, tempRepo } from "../../../harness/lib/domainmapkit.mjs";
import { SOCK_ROOT_ENV } from "../../../harness/lib/sockroot.mjs";
import { spawnBackstopMs } from "../../../harness/lib/spawnbackstop.mjs";
import { MANIFEST_ENV } from "../suite-supervise.mjs";
import { childEnv } from "../domainslib/child.mjs";
import { cleanFixtureEnv, repoLocationKeys } from "../suiteclone.mjs";

const ROOT = join(import.meta.dirname, "..", "..", "..");
const SHARD = join(ROOT, "scripts", "test-parallel.mjs");

test("#2215 a domain child the domains runner spawns sees DO_NOT_TRACK=1 even when the parent env poisons it", () => {
  const map = fixtureMap();
  map.domains = map.domains.map((d) =>
    d.name === "host"
      ? { ...d, requires: [], suite: [{ command: "node --test test/child.test.mjs", tap: true, bite: false, rootGlobs: [] }] }
      : d,
  );
  const repo = tempRepo({ manifestText: JSON.stringify(map, null, 2) });
  const scratch = mkdtempSync(join(tmpdir(), "suite-childenv-run-"));
  try {
    repo.commit(
      "test/child.test.mjs",
      'import { test } from "node:test";\nimport assert from "node:assert/strict";\ntest("the domain child carries DO_NOT_TRACK=1", () => { assert.equal(process.env.DO_NOT_TRACK, "1"); });\n',
    );
    const parent = { ...cleanFixtureEnv(), DO_NOT_TRACK: "0", NODE_TEST_CONTEXT: join(tmpdir(), "poisoned-context") };
    const r = spawnSync(process.execPath, [RUNNER, "run", "--root", repo.dir, "--base", "HEAD~1", "--all", "--log", join(scratch, "run.log")], {
      cwd: repo.dir,
      encoding: "utf8",
      timeout: spawnBackstopMs(),
      env: parent,
    });
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  } finally {
    rmSync(repo.dir, { recursive: true, force: true });
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("#2215 the shard child keeps exactly its current env keys: the parent's, less the strip set, plus the shard's own extras", () => {
  const dir = mkdtempSync(join(tmpdir(), "suite-childenv-keys-"));
  try {
    const keysFile = join(dir, "keys.json");
    writeFileSync(
      join(dir, "keys.test.mjs"),
      `import { test } from "node:test";\nimport { writeFileSync } from "node:fs";\ntest("the shard child dumps its env keys", () => { writeFileSync(process.env.SHARD_KEYS_FILE, JSON.stringify(Object.keys(process.env))); });\n`,
    );
    const parent = {
      ...cleanFixtureEnv(),
      DO_NOT_TRACK: "0",
      NODE_TEST_CONTEXT: join(tmpdir(), "poisoned-context"),
      TMPDIR: dir,
      SHARD_KEYS_FILE: keysFile,
      [MANIFEST_ENV]: join(dir, "supervisor-manifest.txt"),
      CEZAR_SLOT_HELD: "1:0:1",
    };
    const r = spawnSync(process.execPath, [SHARD, join(dir, "*.test.mjs")], {
      cwd: dir,
      encoding: "utf8",
      timeout: spawnBackstopMs(),
      env: parent,
    });
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    const seen = new Set(JSON.parse(readFileSync(keysFile, "utf8")));
    seen.delete("NODE_TEST_CONTEXT");
    const ambientCoverage = Boolean(process.env.NODE_V8_COVERAGE);
    assert.equal(
      seen.has("NODE_V8_COVERAGE"),
      ambientCoverage,
      "the runner strips NODE_V8_COVERAGE from the composed env, but node re-propagates that one key from the spawning process's own environment at spawn, below the seam, so a coverage-capture run whose own process carries it puts it back into the child's dump and a plain run does not",
    );
    const expected = new Set(Object.keys(parent));
    expected.delete("NODE_TEST_CONTEXT");
    expected.delete(MANIFEST_ENV);
    if (ambientCoverage) expected.add("NODE_V8_COVERAGE");
    for (const key of ["DO_NOT_TRACK", "TMPDIR", SOCK_ROOT_ENV, "NODE_OPTIONS", "SUITE_TEST_FILE"]) expected.add(key);
    assert.deepEqual(seen, expected);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#2215 the domain child's env keys are the parent's, less the strip set and the git location, plus its own extras", () => {
  const location = repoLocationKeys();
  const parent = {
    ...cleanFixtureEnv(),
    DO_NOT_TRACK: "0",
    NODE_TEST_CONTEXT: join(tmpdir(), "poisoned-context"),
    NODE_V8_COVERAGE: join(tmpdir(), "poisoned-coverage"),
    GIT_DIR: "/elsewhere/.git",
    GIT_WORK_TREE: "/elsewhere",
    GIT_INDEX_FILE: "/elsewhere/index",
    GIT_SSL_CAINFO: "/ca.pem",
  };
  const env = childEnv(true, "node --test test/*.test.mjs", parent);
  assert.equal(env.DO_NOT_TRACK, "1", "the domain child carries the same DO_NOT_TRACK pin the shard child has carried since #2187, and the drift between the two runners is the receipt this ticket exists for");
  const expected = new Set(Object.keys(parent).filter((key) => key !== "NODE_TEST_CONTEXT" && key !== "NODE_V8_COVERAGE" && !location.includes(key)));
  for (const key of ["DO_NOT_TRACK", "CI", "NODE_OPTIONS"]) expected.add(key);
  assert.deepEqual(new Set(Object.keys(env)), expected);
});