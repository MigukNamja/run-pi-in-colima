import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { cleanFixtureEnv } from "../suiteclone.mjs";
import { directDependencies, installGaps, installRefusal } from "../suite-installcheck.mjs";
import { spawnBackstopMs } from "../../../harness/lib/spawnbackstop.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const TEST_PARALLEL = join(ROOT, "scripts", "test-parallel.mjs");

const git = (dir, words) => spawnSync("git", words, { cwd: dir, encoding: "utf8" });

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
  git(dir, ["init", "-q"]);
  git(dir, ["-c", "user.name=fixture", "-c", "user.email=fixture@example.com", "add", "-A"]);
  git(dir, ["-c", "user.name=fixture", "-c", "user.email=fixture@example.com", "commit", "-qm", "fixture"]);
  return dir;
}

function stubProvisioner(dir, deps, body) {
  mkdirSync(join(dir, "bin", "lib"), { recursive: true });
  const fill = deps.map((d) => `mkdir -p "node_modules/${d}"; printf '{"name":"${d}","version":"1.0.0"}' > "node_modules/${d}/package.json";`).join(" ");
  const script = body ?? `printf 'worktreeprovision: node_modules copied from /main.\\n'; ${fill}`;
  writeFileSync(join(dir, "bin", "lib", "worktreeprovision.sh"), `#!/usr/bin/env bash\nset -euo pipefail\n${script}\n`);
}

function spawnTestParallel(dir, args = [join(dir, "*.test.mjs")]) {
  return spawnSync(process.execPath, [TEST_PARALLEL, ...args], {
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

test("the stock sandcastle CLI is optional — a tree missing it is not refused, the runner omits its suites instead", () => {
  const dir = fixtureRepo(["dep-a", "@ai-hero/sandcastle"], ["dep-a"]);
  try {
    assert.deepEqual(directDependencies(dir), ["dep-a", "@ai-hero/sandcastle"], "the fixture must still declare the optional dependency, or the case below proves nothing");
    assert.deepEqual(installGaps(dir), [], "a missing optional dependency was reported as a gap, so the whole suite would be refused over it");
    assert.equal(installRefusal(dir), null, "a tree missing only the optional dependency was refused instead of running the rest");
    const bothMissing = fixtureRepo(["@ai-hero/sandcastle", "dep-b"], []);
    try {
      assert.deepEqual(installGaps(bothMissing), ["dep-b"], "a required dependency missing alongside the optional one stopped being reported");
    } finally {
      rmSync(bothMissing, { recursive: true, force: true });
    }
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
    assert.match(r.stderr, /bash bin\/lib\/worktreeprovision\.sh/);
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
    assert.match(r.stderr, /bash bin\/lib\/worktreeprovision\.sh/);
    assert.doesNotMatch(r.stdout, /# tests/, "no test may run against a partial install");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("test-parallel provisions a gapped tree on demand, then runs the suite", () => {
  const dir = fixtureRepo(["dep-a", "dep-b"], []);
  try {
    stubProvisioner(dir, ["dep-a", "dep-b"]);
    const r = spawnTestParallel(dir);
    assert.equal(r.status, 0, `expected the suite to run after provisioning, got ${r.status}: ${r.stdout}${r.stderr}`);
    assert.doesNotMatch(r.stderr, /refusing to run/);
    assert.match(r.stdout, /^# tests 1$/m);
    assert.match(r.stderr, /worktreeprovision: node_modules copied/, "the provisioner's chatter is rerouted off stdout");
    assert.doesNotMatch(r.stdout, /worktreeprovision: node_modules copied/, "the TAP stream stays clean for whatever parses it");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a provisioner that cannot fill the gap leaves the refusal standing", () => {
  const dir = fixtureRepo(["dep-a", "dep-b"], []);
  try {
    stubProvisioner(dir, [], "exit 1");
    const r = spawnTestParallel(dir);
    assert.equal(r.status, 1, `expected refusal exit 1, got ${r.status}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /refusing to run — node_modules is absent/);
    assert.doesNotMatch(r.stdout, /# tests/, "no test may run against an unfilled install");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a rejected invocation never reaches the provisioner", () => {
  const dir = fixtureRepo(["dep-a", "dep-b"], []);
  try {
    stubProvisioner(dir, ["dep-a", "dep-b"]);
    const r = spawnTestParallel(dir, ["guards/prompt*.test.mjs"]);
    assert.equal(r.status, 1, `expected the glob refusal, got ${r.status}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /is not a <dir>\/\*\*\/\*\.test\.mjs glob/);
    assert.equal(existsSync(join(dir, "node_modules")), false, "a rejected invocation must not provision the tree");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a partial install does not invoke a provisioner that cannot fix it", () => {
  const dir = fixtureRepo(["dep-a", "dep-b"], ["dep-a"]);
  try {
    stubProvisioner(dir, ["dep-a", "dep-b"], "printf ran > provisioned.marker");
    const r = spawnTestParallel(dir);
    assert.equal(r.status, 1, `expected refusal exit 1, got ${r.status}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /refusing to run — node_modules is incomplete/);
    assert.equal(existsSync(join(dir, "provisioned.marker")), false, "the provisioner leaves an existing node_modules alone, so it must not run");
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
