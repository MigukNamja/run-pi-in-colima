import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { cleanFixtureEnv } from "../suiteclone.mjs";
import { directDependencies, installGaps, installRefusal } from "../suite-installcheck.mjs";
import { spawnBackstopMs } from "../../../harness/lib/spawnbackstop.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const TEST_PARALLEL = join(ROOT, "scripts", "test-parallel.mjs");

const git = (dir, ...args) => spawnSync("git", args, { cwd: dir, encoding: "utf8" });

function fixtureRepo(deps, populated) {
  const dir = mkdtempSync(join(tmpdir(), "suiteinstall-"));
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: "fixture", version: "1.0.0", private: true, devDependencies: Object.fromEntries(deps.map((d) => [d, "*"])) }, null, 2),
  );
  writeFileSync(join(dir, "a.test.mjs"), `import { test } from "node:test";\ntest("fixture", () => {});\n`);
  writeFileSync(join(dir, ".gitignore"), "node_modules/\ntmp/\n");
  for (const dep of populated) {
    mkdirSync(join(dir, "node_modules", dep), { recursive: true });
    writeFileSync(join(dir, "node_modules", dep, "package.json"), JSON.stringify({ name: dep, version: "1.0.0" }));
  }
  git(dir, "init", "-q");
  git(dir, "-c", "user.name=fixture", "-c", "user.email=fixture@example.com", "add", "-A");
  git(dir, "-c", "user.name=fixture", "-c", "user.email=fixture@example.com", "commit", "-qm", "fixture");
  return dir;
}

function spawnTestParallel(dir) {
  return spawnSync(process.execPath, [TEST_PARALLEL, join(dir, "*.test.mjs")], {
    cwd: dir,
    encoding: "utf8",
    timeout: spawnBackstopMs(),
    env: cleanFixtureEnv(),
  });
}

test("installGaps and installRefusal read the tree's direct dependencies", () => {
  const dir = fixtureRepo(["dep-a", "dep-b"], ["dep-a"]);
  try {
    assert.deepEqual(directDependencies(dir), ["dep-a", "dep-b"]);
    assert.deepEqual(installGaps(dir), ["dep-b"]);
    assert.match(installRefusal(dir), /incomplete/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a tree with no package.json has no dependencies to probe", () => {
  const dir = mkdtempSync(join(tmpdir(), "suiteinstall-empty-"));
  try {
    assert.deepEqual(directDependencies(dir), []);
    assert.deepEqual(installGaps(dir), []);
    assert.equal(installRefusal(dir), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("test-parallel refuses up front when node_modules is absent and runs no tests", () => {
  const dir = fixtureRepo(["dep-a", "dep-b"], []);
  try {
    const r = spawnTestParallel(dir);
    assert.equal(r.status, 1, `expected refusal exit 1, got ${r.status}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /refusing to run — node_modules is absent/);
    assert.match(r.stderr, /bash bin\/lib\/safeinstall\.sh host ci/);
    assert.match(r.stderr, /dep-a, dep-b/);
    assert.doesNotMatch(r.stdout, /# tests/, "no test may run before the install exists");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("test-parallel refuses up front when the install is partially populated", () => {
  const dir = fixtureRepo(["dep-a", "dep-b"], ["dep-a"]);
  try {
    const r = spawnTestParallel(dir);
    assert.equal(r.status, 1, `expected refusal exit 1, got ${r.status}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /refusing to run — node_modules is incomplete/);
    assert.match(r.stderr, /1 of 2 direct dependencies do not resolve \(dep-b/);
    assert.match(r.stderr, /bash bin\/lib\/safeinstall\.sh host ci/);
    assert.doesNotMatch(r.stdout, /# tests/, "no test may run against a partial install");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("test-parallel behavior is unchanged with a complete install", () => {
  const dir = fixtureRepo(["dep-a", "dep-b"], ["dep-a", "dep-b"]);
  try {
    const r = spawnTestParallel(dir);
    assert.equal(r.status, 0, `expected the suite to run and pass, got ${r.status}: ${r.stdout}${r.stderr}`);
    assert.doesNotMatch(r.stderr, /refusing to run/);
    assert.match(r.stdout, /^# tests 1$/m);
    assert.match(r.stdout, /^# pass 1$/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
