/**
 * Seam: the mirror's zanity step under --staged, the commit-time form the pre-commit hook runs. The
 * index is judged, not the worktree, so a finding an unstaged edit would erase still refuses the
 * commit that carries it, a --production error refuses it whatever the baseline holds, and a baseline
 * grown in the same commit is refused by the ratchet even when the worktree copy hides the growth.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { run, withTempRepo } from "./verifylocal-helpers.mjs";
import { carryCommitZanityGate, pinnedZanity } from "./gatefixturecarry.mjs";

const ROOT = join(import.meta.dirname, "..", "..", "..");
const PIN_ROW = "zanity|binary|0.7.22|v0.7.22|benomahony/zanity|zanity-linux-{arch}|-|x|y|-\n";

function entry(path, rule, id) {
  return { path, line: 1, column: 1, severity: "warning", rule, message: `m ${id}`, id };
}

const baseline = (findings) => JSON.stringify({ schema_version: 1, findings });

function provision(dir, g, findings) {
  mkdirSync(join(dir, "vito", "cezar", "lib"), { recursive: true });
  writeFileSync(join(dir, "vito", "cezar", "lib", "tools.list"), PIN_ROW);
  cpSync(join(ROOT, ".github", "scripts", "zanity-ratchet.mjs"), join(dir, ".github", "scripts", "zanity-ratchet.mjs"));
  cpSync(join(ROOT, ".github", "scripts", "zanitysem.mjs"), join(dir, ".github", "scripts", "zanitysem.mjs"));
  cpSync(join(ROOT, ".github", "scripts", "zanitymodel.mjs"), join(dir, ".github", "scripts", "zanitymodel.mjs"));
  cpSync(join(ROOT, ".github", "scripts", "gateverdict.mjs"), join(dir, ".github", "scripts", "gateverdict.mjs"));
  writeFileSync(join(dir, ".zanity-baseline.json"), baseline(findings));
  writeFileSync(join(dir, "probe.mjs"), "export const ok = 1;\n");
  g(["add", "-A"]);
  g(["commit", "-q", "-m", "provision"]);
}

const WARN_ON_BAD = `grep -q BAD ./probe.mjs 2>/dev/null || exit 0
case "$*" in
  *--json*) printf '{"findings":[{"path":"probe.mjs","line":1,"severity":"warning","rule":"wide-scope","message":"probe","fix":"move it"}]}'; exit 0 ;;
esac
echo "wide-scope / probe.mjs"
exit 1`;

const ERROR_IN_PRODUCTION = `case "$*" in
  *--production*)
    case "$*" in
      *--json*) echo '[{"path":"probe.mjs","line":1,"severity":"error","rule":"assertion-density","message":"it needs two assertions","fix":"assert the contract"}]' ;;
      *) echo "probe.mjs:1 assertion-density: it needs two assertions" ;;
    esac
    exit 1 ;;
esac
exit 0`;

function fakeZanity(check) {
  const dir = mkdtempSync(join(tmpdir(), "verifylocal-zanity-staged-"));
  writeFileSync(join(dir, "zanity"), `#!/usr/bin/env bash\ncase "$1" in --version) echo "zanity 0.7.22"; exit 0 ;; esac\n${check}\n`);
  chmodSync(join(dir, "zanity"), 0o755);
  return dir;
}

function stagedRun(dir, bin, args = []) {
  const env = { VERIFY_BASE: "main", PATH: `${bin}:${process.env.PATH}` };
  return run(["--only", "zanity", ...args], { cwd: dir, script: join(dir, ".github", "scripts", "verify-local.sh"), env });
}

test("the staged run judges the index, so a finding an unstaged edit would erase still refuses the commit", () => {
  withTempRepo((dir, g) => {
    provision(dir, g, [entry("probe.mjs", "wide-scope", "1")]);
    writeFileSync(join(dir, "probe.mjs"), "export const BAD = 1;\n");
    g(["add", "-A"]);
    writeFileSync(join(dir, "probe.mjs"), "export const ok = 2;\n");
    const bin = fakeZanity(WARN_ON_BAD);
    try {
      const loose = stagedRun(dir, bin);
      assert.equal(loose.status, 0, `the worktree carries no finding, so the whole-tree run passes: ${loose.out}`);
      const staged = stagedRun(dir, bin, ["--staged"]);
      assert.equal(staged.status, 1, `the index carries the finding, so the commit is refused: ${staged.out}`);
      assert.match(staged.out, /wide-scope/);
      assert.match(staged.out, /FAIL zanity/);
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  });
});

test("a clean index passes the staged run, so the commit-time gate refuses no honest commit", () => {
  withTempRepo((dir, g) => {
    provision(dir, g, [entry("probe.mjs", "wide-scope", "1")]);
    const bin = fakeZanity(WARN_ON_BAD);
    try {
      const staged = stagedRun(dir, bin, ["--staged"]);
      assert.equal(staged.status, 0, staged.out);
      assert.match(staged.stdout, /PASS zanity/);
      const head = g(["rev-parse", "HEAD"]).trim().slice(0, 8);
      assert.match(staged.out, new RegExp(`against ${head}`), "the ratchet judges HEAD against the index, not the merge-base with main");
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  });
});

test("a --production error in the index refuses the commit whatever the baseline holds", () => {
  withTempRepo((dir, g) => {
    provision(dir, g, [entry("probe.mjs", "assertion-density", "1")]);
    const bin = fakeZanity(ERROR_IN_PRODUCTION);
    try {
      const staged = stagedRun(dir, bin, ["--staged"]);
      assert.equal(staged.status, 1, `the index carries the error, so the commit is refused: ${staged.out}`);
      assert.match(staged.out, /zero tolerance: a --production error refuses whatever \.zanity-baseline\.json holds/);
      assert.match(staged.out, /"rule":"assertion-density"/, `the verdict names the error: ${staged.out}`);
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  });
});

test("a baseline grown in the same commit is refused even when the worktree copy hides the growth", () => {
  withTempRepo((dir, g) => {
    const held = entry("probe.mjs", "wide-scope", "1");
    provision(dir, g, [held]);
    writeFileSync(join(dir, ".zanity-baseline.json"), baseline([held, entry("probe.mjs", "vague-error", "2")]));
    g(["add", "-A"]);
    writeFileSync(join(dir, ".zanity-baseline.json"), baseline([held]));
    const bin = fakeZanity(WARN_ON_BAD);
    try {
      assert.equal(stagedRun(dir, bin).status, 0, "the worktree baseline never grew, so the whole-tree run passes");
      const staged = stagedRun(dir, bin, ["--staged"]);
      assert.equal(staged.status, 1, `the index grew the baseline, so the commit is refused: ${staged.out}`);
      assert.match(staged.out, /probe\.mjs:1 vague-error 2/);
      assert.match(staged.out, /the baseline may only shrink/);
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  });
});

test("a tree whose staged baseline is gone is refused, never passed", () => {
  withTempRepo((dir, g) => {
    provision(dir, g, [entry("probe.mjs", "wide-scope", "1")]);
    g(["rm", "-q", "-f", ".zanity-baseline.json"]);
    const bin = fakeZanity(WARN_ON_BAD);
    try {
      const staged = stagedRun(dir, bin, ["--staged"]);
      assert.equal(staged.status, 1, `a commit that drops the baseline is refused: ${staged.out}`);
      assert.match(staged.out, /the index carries no \.zanity-baseline\.json/);
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  });
});

function zanityHookRepo(dir) {
  const git = (words) => spawnSync("git", words, { cwd: dir, encoding: "utf8" });
  const stub = join(dir, ".stub");
  git(["init", "-q", "-b", "main"]);
  git(["config", "user.email", "t@t"]);
  git(["config", "user.name", "t"]);
  mkdirSync(join(dir, "comment-gate", "src"), { recursive: true });
  mkdirSync(stub, { recursive: true });
  carryCommitZanityGate(dir, stub);
  for (const name of ["humanonlygate.mjs", "human-only-paths.json", "dependency-surface.json"]) {
    cpSync(join(ROOT, ".github", "scripts", name), join(dir, ".github", "scripts", name));
  }
  cpSync(join(ROOT, ".githooks", "pre-commit"), join(dir, "pre-commit"));
  cpSync(join(ROOT, "scanners", "src"), join(dir, "scanners", "src"), { recursive: true });
  writeFileSync(join(dir, "comment-gate", "src", "nocomments.mjs"), "process.exit(0);\n");
  writeFileSync(join(stub, "gitleaks"), "#!/bin/sh\nexit 0\n");
  chmodSync(join(stub, "gitleaks"), 0o755);
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "base"]);
  return stub;
}

test("the pre-commit hook runs the staged form, blocks the commit that adds a finding, and blocks a manual commit too", () => {
  const dir = mkdtempSync(join(tmpdir(), "zanity-hook-"));
  try {
    const stub = zanityHookRepo(dir);
    const zanityAt = (code) => {
      writeFileSync(join(stub, "zanity"), `#!/bin/sh\necho "zanity ${pinnedZanity()}"\nexit ${code}\n`);
      chmodSync(join(stub, "zanity"), 0o755);
    };
    writeFileSync(join(dir, "new.txt"), "new\n");
    spawnSync("git", ["add", "-A"], { cwd: dir });
    const hook = (agent) =>
      spawnSync("bash", [join(dir, "pre-commit")], {
        cwd: dir,
        encoding: "utf8",
        env: { PATH: `${stub}:${dirname(process.execPath)}:/usr/bin:/bin`, HOME: dir, ...(agent ? { PI_CODING_AGENT: "true" } : {}) },
      });
    zanityAt(0);
    assert.equal(hook(true).status, 0, "a clean commit clears the hook");
    assert.equal(hook(false).status, 0, "a clean commit from a plain terminal clears the hook too");
    zanityAt(1);
    const blocked = hook(true);
    assert.equal(blocked.status, 1, `a commit staging a new finding is blocked: ${blocked.stderr}`);
    assert.match(blocked.stderr, /zanity-gate: commit blocked/);
    assert.match(blocked.stderr, /--only zanity --staged/);
    const blockedManual = hook(false);
    assert.equal(blockedManual.status, 1, `a manual commit staging a new finding is blocked too: ${blockedManual.stderr}`);
    assert.match(blockedManual.stderr, /zanity-gate: commit blocked/);
    assert.doesNotMatch(blockedManual.stderr, /agentic/, "the refusal must not name an agent commit the human did not make");
    rmSync(join(dir, ".github", "scripts", "verify-local.sh"));
    assert.match(hook(true).stderr, /verify-local\.sh is missing/, "a missing step fail-closes the commit, never passes it");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the hook's wiring is named where a reader looks, and no gate is left to skip it silently", () => {
  const hook = readFileSync(join(ROOT, ".githooks", "pre-commit"), "utf8");
  assert.match(hook, /--only zanity --staged --strict/, "the hook must run the staged form under --strict, so a missing tool blocks");
  assert.match(hook, /the baseline may only shrink/, "the refusal must name the ratchet, or the fix looks like growing the baseline");
});

const SEMANTIC_DEAD = `case "$*" in
  *--semantic*) echo "could not embed 1 text: ConnectionFailed" >&2; exit 74 ;;
esac
exit 0`;

const SEMANTIC_CLEAN = `case "$*" in
  *--semantic*) exit 0 ;;
esac
exit 0`;

const SEMANTIC_ON = '[semantic]\nurl = "http://127.0.0.1:8080"\nmodel = "google/embeddinggemma-2"\n';

test("the staged run asks the semantic layer over the staged files, and the whole tree stays out of it", () => {
  withTempRepo((dir, g) => {
    provision(dir, g, [entry("probe.mjs", "wide-scope", "1")]);
    writeFileSync(join(dir, "zanity.toml"), SEMANTIC_ON);
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "semantic on"]);
    writeFileSync(join(dir, "extra.mjs"), "export const extra = 1;\n");
    g(["add", "-A"]);
    const bin = fakeZanity(SEMANTIC_CLEAN);
    try {
      const staged = stagedRun(dir, bin, ["--staged"]);
      assert.equal(staged.status, 0, `the semantic layer reports and never refuses: ${staged.out}`);
      assert.match(staged.out, /zanity-sem: ran --production --semantic over the 1 staged file\(s\)/, `the pass must name what it embedded: ${staged.out}`);
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  });
});

test("a semantic layer whose server does not answer still lets the commit through, and says why", () => {
  withTempRepo((dir, g) => {
    provision(dir, g, [entry("probe.mjs", "wide-scope", "1")]);
    writeFileSync(join(dir, "zanity.toml"), SEMANTIC_ON);
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "semantic on"]);
    writeFileSync(join(dir, "extra.mjs"), "export const extra = 1;\n");
    g(["add", "-A"]);
    const bin = fakeZanity(SEMANTIC_DEAD);
    try {
      const staged = stagedRun(dir, bin, ["--staged"]);
      assert.equal(staged.status, 0, `a model layer never refuses a commit: ${staged.out}`);
      assert.match(staged.out, /zanity-sem: SKIP — the semantic server did not answer/);
      assert.match(staged.out, /PASS zanity/);
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  });
});

test("a tree with no [semantic] url skips the pass, so the deterministic step still runs with no model", () => {
  withTempRepo((dir, g) => {
    provision(dir, g, [entry("probe.mjs", "wide-scope", "1")]);
    writeFileSync(join(dir, "extra.mjs"), "export const extra = 1;\n");
    g(["add", "-A"]);
    const bin = fakeZanity(SEMANTIC_CLEAN);
    try {
      const staged = stagedRun(dir, bin, ["--staged"]);
      assert.equal(staged.status, 0, staged.out);
      assert.match(staged.out, /zanity-sem: SKIP — no \[semantic\] url in zanity\.toml/, `the pass must say the layer never probed: ${staged.out}`);
      assert.match(staged.out, /PASS zanity/);
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  });
});