
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const SCRIPT = join(import.meta.dirname, "..", "zanity-ratchet.mjs");

function finding(path, rule, id) {
  return { path, line: 1, column: 1, severity: "warning", rule, message: `m ${id}`, id };
}

function withRepo(initial, fn) {
  const dir = mkdtempSync(join(tmpdir(), "zanity-ratchet-"));
  const git = (words) => {
    const r = spawnSync("git", words, { cwd: dir, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
  };
  const put = (list) => writeFileSync(join(dir, ".zanity-baseline.json"), JSON.stringify({ schema_version: 1, findings: list }));
  git(["init", "-q", "-b", "main"]);
  git(["config", "user.email", "t@example.com"]);
  git(["config", "user.name", "T"]);
  git(["config", "commit.gpgsign", "false"]);
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src", "a.mjs"), "export const a = 1;\n");
  mkdirSync(join(dir, "vito", "cezar", "lib"), { recursive: true });
  writeFileSync(join(dir, "vito", "cezar", "lib", "tools.list"), "zanity|binary|0.7.41|v0.7.41|x|y|-|shaZ1|shaZ2|-\nrg|release|15.2.0|v15.2.0|x|y|-|shaR1|shaR2|-\n");
  put(initial);
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "base"]);
  git(["checkout", "-q", "-b", "feature"]);
  try {
    const check = (extra = []) => spawnSync("node", [SCRIPT, "--base", "main", "--head", "HEAD", ...extra], { cwd: dir, encoding: "utf8" });
    return fn({ dir, git, put, check });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const OLD = [finding("src/a.mjs", "vague-error", "1"), finding("src/a.mjs", "wide-scope", "2")];

test("#1477: an unchanged baseline and a shrunk one pass", () => {
  withRepo(OLD, ({ put, check }) => {
    assert.equal(check().status, 0);
    put([OLD[0]]);
    assert.equal(check().status, 0);
  });
});

test("#1477: a baseline that gains an id is refused and names it", () => {
  withRepo(OLD, ({ put, check }) => {
    put([...OLD, finding("src/a.mjs", "vague-error", "3")]);
    const r = check();
    assert.equal(r.status, 1);
    assert.match(r.stderr, /src\/a\.mjs:1 vague-error 3/);
  });
});

test("#1477: a pure rename re-baselined in the same commit passes", () => {
  withRepo(OLD, ({ dir, git, put, check }) => {
    git(["mv", "src/a.mjs", "src/b.mjs"]);
    put(OLD.map((e, i) => finding("src/b.mjs", e.rule, `n${i}`)));
    assert.equal(check().status, 0, check().stderr);
  });
});

test("#1477: a rename plus a genuinely new finding is refused even when the counts match", () => {
  withRepo(OLD, ({ git, put, check }) => {
    git(["mv", "src/a.mjs", "src/b.mjs"]);
    put([finding("src/b.mjs", "vague-error", "n0"), finding("src/b.mjs", "vague-error", "n1")]);
    const r = check();
    assert.equal(r.status, 1);
    assert.match(r.stderr, /vague-error/);
  });
});

test("#1477: a changed zanity pin in tools.list exempts the growth it re-keys", () => {
  withRepo(OLD, ({ dir, git, put, check }) => {
    const tools = join(dir, "vito", "cezar", "lib", "tools.list");
    writeFileSync(tools, readFileSync(tools, "utf8").replace("0.7.41", "0.8.6"));
    put([...OLD, finding("src/a.mjs", "vague-error", "9")]);
    git(["add", "-A"]);
    assert.equal(check().status, 0, "the pin bump re-keys findings, so the growth is the bump, not new debt");
  });
});

test("#1477: a tools.list change that leaves the zanity version alone exempts no growth", () => {
  withRepo(OLD, ({ dir, git, put, check }) => {
    const tools = join(dir, "vito", "cezar", "lib", "tools.list");
    writeFileSync(tools, readFileSync(tools, "utf8").replace("shaZ1", "shaZ3"));
    put([...OLD, finding("src/a.mjs", "vague-error", "9")]);
    git(["add", "-A"]);
    assert.equal(check().status, 1, "a digest-only re-pin does not re-key findings");
  });
});

test("#1477: a non-zanity row change in tools.list exempts no growth", () => {
  withRepo(OLD, ({ dir, git, put, check }) => {
    const tools = join(dir, "vito", "cezar", "lib", "tools.list");
    writeFileSync(tools, readFileSync(tools, "utf8").replace("15.2.0", "15.3.0"));
    put([...OLD, finding("src/a.mjs", "vague-error", "9")]);
    git(["add", "-A"]);
    assert.equal(check().status, 1, "only the zanity row's version exempts growth");
  });
});

test("#1477: no resolvable merge-base fails under --strict and warns otherwise; a base without a baseline is the introducing range", () => {
  withRepo(OLD, ({ dir, check }) => {
    const bad = (extra) => spawnSync("node", [SCRIPT, "--base", "nope", "--head", "HEAD", ...extra], { cwd: dir, encoding: "utf8" });
    assert.equal(bad(["--strict"]).status, 1);
    assert.equal(bad([]).status, 0);
    assert.match(readFileSync(join(dir, ".zanity-baseline.json"), "utf8"), /findings/);
    assert.equal(check().status, 0);
  });
  const dir = mkdtempSync(join(tmpdir(), "zanity-ratchet-"));
  try {
    const git = (words) => spawnSync("git", words, { cwd: dir, encoding: "utf8" });
    git(["init", "-q", "-b", "main"]);
    git(["-c", "user.email=t@e.c", "-c", "user.name=T", "commit", "-q", "--allow-empty", "-m", "base"]);
    writeFileSync(join(dir, ".zanity-baseline.json"), JSON.stringify({ findings: OLD }));
    const r = spawnSync("node", [SCRIPT, "--base", "main", "--head", "HEAD", "--strict"], { cwd: dir, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function stagedCheck(dir, extra = []) {
  return spawnSync("node", [SCRIPT, "--base", "HEAD", "--head", "HEAD", "--staged", ...extra], { cwd: dir, encoding: "utf8" });
}

test("the commit-time form reads the index, so growth staged in the commit is refused while the worktree copy passes", () => {
  withRepo(OLD, ({ dir, git, put, check }) => {
    put([...OLD, finding("src/a.mjs", "vague-error", "3")]);
    git(["add", "-A"]);
    put(OLD);
    assert.equal(check().status, 0, "the worktree baseline never grew");
    const r = stagedCheck(dir);
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /src\/a\.mjs:1 vague-error 3/);
  });
});

test("a rename re-baselined in the same commit passes the commit-time form", () => {
  withRepo(OLD, ({ dir, git, put }) => {
    git(["mv", "src/a.mjs", "src/b.mjs"]);
    put(OLD.map((e, i) => finding("src/b.mjs", e.rule, `n${i}`)));
    git(["add", "-A"]);
    const r = stagedCheck(dir);
    assert.equal(r.status, 0, r.stderr);
  });
});

test("the commit-time form refuses a tree whose staged baseline is gone", () => {
  withRepo(OLD, ({ dir, git }) => {
    git(["rm", "-q", "-f", ".zanity-baseline.json"]);
    const r = stagedCheck(dir);
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /the index carries no \.zanity-baseline\.json/);
  });
});