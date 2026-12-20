/**
 * Seam: .github/scripts/guarddeletiongate.mjs and its two hook layers (#2236) —
 * the cdbd3d1bb scenario pinned: a staged deletion of a guard test whose
 * message names nothing is refused, naming the file, the rule and the escapes;
 * the Removes-guard: <path>: <reason> trailer and a message carrying the
 * basename both allow; an unjudged file deletes silently; a rename is not a
 * deletion; the push layer judges each non-merge commit of the range against
 * its own message and skips merge resolutions; and the wiring — both hooks
 * name the gate, prepare-commit-msg is executable, marker-gated and exempts
 * the editor's template source, and comment-gate's resolver names it.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { resolveLang } from "../comment-gate/src/nocomments/lang.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const GATE = join(ROOT, ".github", "scripts", "guarddeletiongate.mjs");
const HOOK = join(ROOT, ".githooks", "prepare-commit-msg");
const GUARD = "guards/timingratchet.test.mjs";

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "guarddeletion-"));
  const git = (...args) => {
    const done = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    assert.equal(done.status, 0, `git ${args.join(" ")} failed in ${dir}: ${done.stderr}`);
    return done.stdout;
  };
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@t");
  git("config", "user.name", "t");
  mkdirSync(join(dir, "guards"), { recursive: true });
  writeFileSync(join(dir, GUARD), "test\n");
  writeFileSync(join(dir, "docs.md"), "docs\n");
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  return { dir, git };
}

function judge(cwd, message, args = ["check", "--staged", "--message-stdin"]) {
  const done = spawnSync("node", [GATE, ...args], { cwd, input: message, encoding: "utf8" });
  assert.equal(typeof done.status, "number", `the gate exited without a status in ${cwd}`);
  return done;
}

test("a staged guard-test deletion the message does not name is refused, naming the file", (t) => {
  const { dir, git } = fixture();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  git("rm", "-q", GUARD);
  const done = judge(dir, "#2236: cleanup\n");
  assert.equal(done.status, 1, `an unnamed guard deletion was allowed: ${done.stdout}${done.stderr}`);
  assert.ok(done.stderr.includes(GUARD), `the refusal does not name the deleted file: ${done.stderr}`);
  assert.ok(done.stderr.includes("Removes-guard") && done.stderr.includes("--no-verify"), `the refusal does not carry the rule and the escapes: ${done.stderr}`);
});

test("the Removes-guard trailer and a basename-carrying message both allow the deletion", (t) => {
  const { dir, git } = fixture();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  git("rm", "-q", GUARD);
  assert.equal(judge(dir, `#2236: cleanup\n\nRemoves-guard: ${GUARD}: the ratchet moved to the shape gate\n`).status, 0, "the trailer does not acknowledge the deletion");
  assert.equal(judge(dir, "#2236: drop timingratchet.test.mjs\n").status, 0, "a message carrying the basename does not acknowledge the deletion");
});

test("an unjudged deletion passes silently and a test file outside guards/ is judged", (t) => {
  const { dir, git } = fixture();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  git("rm", "-q", "docs.md");
  assert.equal(judge(dir, "#2236: docs\n").status, 0, "an unjudged deletion was refused");
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src", "widget.test.mjs"), "test\n");
  git("add", "-A");
  git("commit", "-q", "-m", "add widget");
  git("rm", "-q", "src/widget.test.mjs");
  assert.equal(judge(dir, "#2236: cleanup\n").status, 1, "a deleted *.test.mjs outside guards/ was allowed");
});

test("a rename out of guards/ is not a deletion", (t) => {
  const { dir, git } = fixture();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  git("mv", GUARD, "widget.test.mjs");
  assert.equal(judge(dir, "#2236: move\n").status, 0, "a rename was judged as a deletion");
});

test("the push layer judges each non-merge commit against its own message", (t) => {
  const { dir, git } = fixture();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const base = git("rev-parse", "HEAD").trim();
  git("rm", "-q", GUARD);
  git("commit", "-q", "-m", "wip");
  const refused = judge(dir, "", ["check", "--base", base, "--head", "HEAD"]);
  assert.equal(refused.status, 1, `the push layer allowed an unnamed guard deletion: ${refused.stdout}${refused.stderr}`);
  assert.ok(refused.stderr.includes(GUARD), `the push-layer refusal does not name the file: ${refused.stderr}`);
  git("commit", "-q", "--amend", "-m", `wip\n\nRemoves-guard: ${GUARD}: retired\n`);
  assert.equal(judge(dir, "", ["check", "--base", base, "--head", "HEAD"]).status, 0, "the push layer refused a deletion its own message acknowledges");
});

test("a merge resolution's deletion is not judged", (t) => {
  const { dir, git } = fixture();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const base = git("rev-parse", "HEAD").trim();
  git("checkout", "-q", "-b", "side");
  writeFileSync(join(dir, "side.md"), "side\n");
  git("add", "-A");
  git("commit", "-q", "-m", "side work");
  git("checkout", "-q", "main");
  git("merge", "-q", "--no-ff", "--no-commit", "side");
  git("rm", "-q", GUARD);
  git("commit", "-q", "-m", "Merge branch 'side'");
  assert.equal(judge(dir, "", ["check", "--base", base, "--head", "HEAD"]).status, 0, "a merge resolution's deletion was refused");
});

test("a merge in progress is judged against what its resolution introduces, not what it inherits", (t) => {
  const { dir, git } = fixture();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  git("checkout", "-q", "-b", "side");
  git("rm", "-q", GUARD);
  git("commit", "-q", "-m", `retire the ratchet\n\nRemoves-guard: ${GUARD}: retired\n`);
  git("checkout", "-q", "main");
  writeFileSync(join(dir, "main.md"), "main\n");
  git("add", "-A");
  git("commit", "-q", "-m", "main work");
  git("merge", "-q", "--no-commit", "side");
  assert.equal(judge(dir, "Merge branch 'side'\n").status, 0, "a merge inheriting an acknowledged guard deletion was refused");
  git("merge", "--abort");
  writeFileSync(join(dir, GUARD), "main edit\n");
  git("add", "-A");
  git("commit", "-q", "-m", "main edit");
  git("checkout", "-q", "-b", "side2", "HEAD~1");
  writeFileSync(join(dir, GUARD), "side edit\n");
  git("add", "-A");
  git("commit", "-q", "-m", "side edit");
  git("checkout", "-q", "main");
  const conflicted = spawnSync("git", ["merge", "side2"], { cwd: dir, encoding: "utf8" });
  assert.notEqual(conflicted.status, 0, "the merge did not conflict, so the pin does not pin a resolution");
  rmSync(join(dir, GUARD));
  git("add", "-A");
  assert.equal(judge(dir, "Merge branch 'side2'\n").status, 1, "a resolution that deletes a guard file unnamed was allowed");
  assert.equal(judge(dir, `Merge branch 'side2'\n\nRemoves-guard: ${GUARD}: retired\n`).status, 0, "a named resolution deletion was refused");
});

test("usage and unresolvable refs exit 2, never a silent pass", (t) => {
  const { dir } = fixture();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(spawnSync("node", [GATE], { cwd: dir, encoding: "utf8" }).status, 2, "a bare invocation did not exit 2");
  assert.equal(judge(dir, "", ["check", "--base", "nosuchref", "--head", "HEAD"]).status, 2, "an unresolvable base did not exit 2");
  assert.equal(judge(dir, "", ["check", "--staged"]).status, 2, "the staged judge without a message did not exit 2");
});

test("both hooks wire the gate and prepare-commit-msg is executable and marker-gated", (t) => {
  const { dir, git } = fixture();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const prePush = readFileSync(join(ROOT, ".githooks", "pre-push"), "utf8");
  const hookText = readFileSync(HOOK, "utf8");
  assert.ok(prePush.includes("guarddeletiongate.mjs") && prePush.includes("check --base"), `pre-push does not wire the guard-deletion gate: ${prePush.slice(0, 200)}`);
  assert.ok(hookText.includes("guarddeletiongate.mjs") && hookText.includes("check --staged --message-stdin"), "prepare-commit-msg does not wire the gate");
  assert.notEqual(statSync(HOOK).mode & 0o111, 0, "prepare-commit-msg is not executable");
  assert.equal(resolveLang(".githooks/prepare-commit-msg"), "sh", "comment-gate's resolver does not name the new hook");
  mkdirSync(join(dir, ".github", "scripts"), { recursive: true });
  cpSync(GATE, join(dir, ".github", "scripts", "guarddeletiongate.mjs"));
  git("rm", "-q", GUARD);
  const msg = join(dir, "msg");
  const runHook = (source, env) => spawnSync("bash", [HOOK, msg, source], { cwd: dir, env, encoding: "utf8" });
  writeFileSync(msg, "#2236: cleanup\n");
  const manualEnv = { ...process.env };
  delete manualEnv.PI_CODING_AGENT;
  assert.equal(runHook("message", { ...process.env, PI_CODING_AGENT: "1" }).status, 1, "the hook allowed an unnamed guard deletion in an agent commit");
  assert.equal(runHook("message", manualEnv).status, 0, "the hook gated a manual terminal commit");
  assert.equal(runHook("template", { ...process.env, PI_CODING_AGENT: "1" }).status, 0, "the hook refused an editor commit's template source, which the push layer must judge instead");
  writeFileSync(msg, `#2236: cleanup\n\nRemoves-guard: ${GUARD}: retired\n`);
  assert.equal(runHook("message", { ...process.env, PI_CODING_AGENT: "1" }).status, 0, "the hook refused an acknowledged deletion");
});
