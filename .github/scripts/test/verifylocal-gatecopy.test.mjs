/**
 * Seam: .github/scripts/test/verifylocal-gatecopy.test.mjs — the gate copy (#2183): in a
 * container sandbox whose tree rides virtiofs, health, reachability and complexity judge a
 * throwaway copy under /tmp that carries the worktree's own judged set and dies with the run;
 * off, the capacity floor, a sandbox without virtiofs and a bad mode all leave the worktree
 * judging itself.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BASH, ROOT, run, withTempRepo } from "./verifylocal-helpers.mjs";

const GATECOPY_LIB = join(ROOT, ".github", "scripts", "verifylocallib", "gatecopy.sh");

const stubs = `
mark() { { pwd; git rev-parse HEAD; git diff --name-only --no-renames main...HEAD; git diff --name-only --no-renames HEAD; git ls-files --others --exclude-standard; } > "$1"; }
step_health() { mark "$GCMARK"; return 0; }
step_reachability() { mark "$GCMARK.r"; return 0; }
step_complexity() { mark "$GCMARK.c"; return 0; }
step_suite() { mark "$GCMARK.s"; return 0; }
`;

function gitOut(dir, words) {
  const r = spawnSync("git", words, { cwd: dir, encoding: "utf8" });
  assert.equal(r.status, 0, `git ${words.join(" ")} failed: ${r.stderr}`);
  return r.stdout;
}

function unionOf(dir) {
  const lists = [
    gitOut(dir, ["diff", "--name-only", "--no-renames", "main...HEAD"]),
    gitOut(dir, ["diff", "--name-only", "--no-renames", "HEAD"]),
    gitOut(dir, ["ls-files", "--others", "--exclude-standard"]),
  ];
  return [...new Set(lists.flatMap((l) => l.split("\n").filter(Boolean)))].sort();
}

function markOf(file) {
  const lines = readFileSync(file, "utf8").split("\n");
  return { pwd: lines[0], head: lines[1], union: [...new Set(lines.slice(2).filter(Boolean))].sort() };
}

function dirtyFixture(dir, g) {
  g(["checkout", "-q", "-b", "work"]);
  writeFileSync(join(dir, "app.mjs"), "export const BASE = 2;\n");
  g(["add", "app.mjs"]);
  g(["commit", "-q", "-m", "work change"]);
  writeFileSync(join(dir, "app.mjs"), "export const BASE = 3;\n");
  rmSync(join(dir, "AGENTS.md"));
  writeFileSync(join(dir, "staged.mjs"), "export const S = 1;\n");
  g(["add", "staged.mjs"]);
  writeFileSync(join(dir, "fresh.txt"), "untracked, not ignored\n");
  writeFileSync(join(dir, "doomed.txt"), "gone from the worktree\n");
  g(["add", "doomed.txt"]);
  g(["commit", "-q", "-m", "doomed"]);
  rmSync(join(dir, "doomed.txt"));
  writeFileSync(join(dir, ".gitignore"), "ignored-by-gitignore.txt\n");
  writeFileSync(join(dir, "ignored-by-gitignore.txt"), "ignored\n");
  appendFileSync(join(dir, ".git", "info", "exclude"), "secret.txt\n");
  writeFileSync(join(dir, "secret.txt"), "ignored by info/exclude\n");
}

function gatecopyRun(overEnv, args, { dirty = true, virtiofs = true } = {}) {
  let out;
  withTempRepo((dir, g, script) => {
    dir = realpathSync(dir);
    const outDir = mkdtempSync(join(tmpdir(), "gatecopy-out-"));
    appendFileSync(join(dir, ".github", "scripts", "verifylocallib", "steps.sh"), stubs);
    if (dirty) dirtyFixture(dir, g);
    const mounts = join(outDir, "mounts");
    const virtiofsLine = virtiofs ? `fake ${dir} virtiofs rw,relatime 0 0\n` : "";
    writeFileSync(mounts, `${virtiofsLine}tmpfs /tmp tmpfs rw,nosuid,nodev 0 0\n`);
    const env = {
      VERIFY_GATE_COPY: "auto",
      VERIFY_GATE_COPY_MOUNTS: mounts,
      VERIFY_GATE_COPY_MIN_KB: "1",
      VERIFY_BASE: "main",
      GCMARK: join(outDir, "mark"),
      ...overEnv,
    };
    const result = run(args, { cwd: dir, script, env });
    const srcHead = gitOut(dir, ["rev-parse", "HEAD"]).trim();
    const srcUnion = unionOf(dir);
    const announced = result.stdout.match(/gate copy: (\S+) —/);
    out = { ...result, dir, srcHead, srcUnion, copyDir: announced ? announced[1] : null, mark: (s) => markOf(join(outDir, `mark${s}`)) };
  });
  return out;
}

const SEQ = ["--only", "health", "--only", "reachability", "--only", "complexity"];

test("the copy carries the worktree's own judged set and dies with the run", () => {
  const r = gatecopyRun({}, SEQ);
  assert.equal(r.status, 0, r.out);
  assert.ok(r.copyDir, "the run must announce the gate copy");
  for (const s of ["", ".r", ".c"]) {
    const m = r.mark(s);
    assert.equal(m.pwd, r.copyDir, "every gate step judges the copy");
    assert.equal(m.head, r.srcHead, "the copy carries the worktree's HEAD");
    assert.deepEqual(m.union, r.srcUnion, "the judged set is the worktree's own, exactly");
  }
  const union = r.srcUnion;
  for (const p of ["app.mjs", "AGENTS.md", "staged.mjs", "fresh.txt", "doomed.txt"]) {
    assert.ok(union.includes(p), `${p} belongs in the judged set`);
  }
  assert.ok(!union.includes("secret.txt"), "info/exclude holds in the copy too");
  assert.ok(!union.includes("ignored-by-gitignore.txt"), ".gitignore holds in the copy too");
  assert.ok(!existsSync(r.copyDir), "the copy must not outlive the run");
});

test("the --all lane judges the copy and keeps the suite on the worktree", () => {
  const r = gatecopyRun({}, ["--all", ...SEQ, "--only", "suite"]);
  assert.equal(r.status, 0, r.out);
  assert.ok(r.copyDir, "the lane run must announce the gate copy");
  for (const s of ["", ".r", ".c"]) assert.equal(r.mark(s).pwd, r.copyDir, `the ${s || " health"} lane step judges the copy`);
  assert.equal(r.mark(".s").pwd, r.dir, "the suite stays on the worktree");
  assert.ok(!existsSync(r.copyDir), "the copy must not outlive the run");
});

test("the copy carries the source's remote-tracking refs, not the clone's own", () => {
  let out;
  withTempRepo((dir, g, script) => {
    const outDir = mkdtempSync(join(tmpdir(), "gatecopy-refs-"));
    const bare = join(outDir, "origin.git");
    assert.equal(spawnSync("git", ["init", "-q", "--bare", "-b", "main", bare], { encoding: "utf8" }).status, 0, "the bare origin must init");
    g(["remote", "add", "origin", bare]);
    g(["push", "-q", "origin", "main"]);
    const seed = mkdtempSync(join(tmpdir(), "gatecopy-seed-"));
    try {
      assert.equal(spawnSync("git", ["clone", "-q", bare, seed], { encoding: "utf8" }).status, 0, "the seed clone must work");
      writeFileSync(join(seed, "advance.txt"), "ahead\n");
      for (const words of [["add", "-A"], ["-c", "user.name=seed", "-c", "user.email=seed@example.com", "commit", "-qm", "ahead"], ["push", "-q", "origin", "main"]]) {
        assert.equal(spawnSync("git", ["-C", seed, ...words], { encoding: "utf8" }).status, 0, `git ${words.join(" ")} in the seed`);
      }
      g(["fetch", "-q", "origin"]);
    } finally {
      rmSync(seed, { recursive: true, force: true });
    }
    appendFileSync(join(dir, ".github", "scripts", "verifylocallib", "steps.sh"), `step_health() { git rev-parse refs/remotes/origin/main > "$GCMARK"; return 0; }\nstep_reachability() { return 0; }\nstep_complexity() { return 0; }\n`);
    const mounts = join(outDir, "mounts");
    writeFileSync(mounts, `fake ${dir} virtiofs rw,relatime 0 0\ntmpfs /tmp tmpfs rw,nosuid,nodev 0 0\n`);
    const result = run(["--only", "health"], { cwd: dir, script, env: { VERIFY_GATE_COPY: "auto", VERIFY_GATE_COPY_MOUNTS: mounts, VERIFY_GATE_COPY_MIN_KB: "1", GCMARK: join(outDir, "refs") } });
    assert.equal(result.status, 0, result.out);
    out = {
      copyOrigin: readFileSync(join(outDir, "refs"), "utf8").trim(),
      srcOrigin: g(["rev-parse", "refs/remotes/origin/main"]).trim(),
      srcLocal: g(["rev-parse", "refs/heads/main"]).trim(),
    };
  });
  assert.notEqual(out.srcOrigin, out.srcLocal, "the fixture's origin/main must be ahead of its local main");
  assert.equal(out.copyOrigin, out.srcOrigin, "the copy carries the source's remote-tracking ref");
});

test("off never copies and the worktree judges itself", () => {
  const r = gatecopyRun({ VERIFY_GATE_COPY: "off" }, SEQ);
  assert.equal(r.status, 0, r.out);
  assert.doesNotMatch(r.out, /gate copy:/, "off must not announce a copy");
  assert.equal(r.mark("").pwd, r.dir, "off leaves the steps on the worktree");
});

test("a full capacity floor sends the steps back to the worktree", () => {
  const r = gatecopyRun({ VERIFY_GATE_COPY_MIN_KB: "999999999" }, SEQ);
  assert.equal(r.status, 0, r.out);
  assert.match(r.stderr, /under the 999999999KB floor/, "the floor must say why it declined");
  assert.doesNotMatch(r.out, /gate copy:/);
  assert.equal(r.mark("").pwd, r.dir);
});

test("on without virtiofs under the tree warns and declines", () => {
  const r = gatecopyRun({ VERIFY_GATE_COPY: "on" }, SEQ, { virtiofs: false });
  assert.equal(r.status, 0, r.out);
  assert.match(r.stderr, /does not ride virtiofs/);
  assert.doesNotMatch(r.out, /gate copy:/);
  assert.equal(r.mark("").pwd, r.dir);
});

test("a bad VERIFY_GATE_COPY mode refuses the run", () => {
  const r = gatecopyRun({ VERIFY_GATE_COPY: "sideways" }, SEQ);
  assert.equal(r.status, 2, r.out);
  assert.match(r.stderr, /VERIFY_GATE_COPY=sideways is not auto, on or off/);
});

test("the mount probe matches path boundaries and takes the longest mount", () => {
  const mounts = mkdtempSync(join(tmpdir(), "gatecopy-mounts-"));
  const file = join(mounts, "mounts");
  writeFileSync(file, "disk / data rw 0 0\nvirtiofs /work virtiofs rw 0 0\nvirtiofs /workx virtiofs rw 0 0\nvirtiofs /work/deep virtiofs rw 0 0\n");
  try {
    const r = spawnSync(BASH, ["-c", 'source "$1"; GATECOPY_MOUNTS="$2"; gatecopy_mount_match virtiofs /work/a; gatecopy_mount_match virtiofs /workx/a; gatecopy_mount_match virtiofs /work2/a; gatecopy_mount_match tmpfs /work/a; gatecopy_mount_match virtiofs /work/deep/x', "bash", GATECOPY_LIB, file], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "/work\n/workx\n\n\n/work/deep\n");
  } finally {
    rmSync(mounts, { recursive: true, force: true });
  }
});