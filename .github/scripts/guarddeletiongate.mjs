#!/usr/bin/env node
/**
 * Seam: the guard-deletion gate (#2236) — a commit that deletes a *.test.mjs
 * file or any file under guards/ must make each deletion conscious: the
 * message names the deleted path by basename, or carries the acknowledgment
 * trailer Removes-guard: <path>: <reason>, the Soft-limit trailer's precedent
 * (scanners/src/ccnscanlib/softscan.py). Two layers, one checker:
 * .githooks/prepare-commit-msg runs `check --staged --message-stdin` for agent
 * commits (the PI_CODING_AGENT marker decides; git hands the final message to
 * this hook only for a -m/-F/merge/squash source, so an editor commit's
 * template source is exempt here and the push layer judges it). A merge in
 * progress is judged against what its resolution introduces, so a deletion the
 * merge inherits from the merged branch — already acknowledged in that
 * branch's own commit — is not re-judged at the merge, and
 * .githooks/pre-push runs `check --base REF --head HEAD` over the pushed range
 * for every committer, each non-merge commit judged against its own message.
 * Fail-closed: an unresolvable ref, an empty message or a git failure is a
 * refusal, never a skip. Exit 0 clean; 1 every unacknowledged deletion named,
 * with the rule and the escapes; 2 usage or internal error.
 * Pin: guards/guarddeletion.test.mjs.
 */
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";

const TRAILER_RE = /^Removes-guard:[ \t]*(.+)$/gm;

function stop(code, lines) {
  assert(code === 1 || code === 2, `stop carried exit code ${JSON.stringify(code)}, and the gate's contract is 0 clean, 1 refusal, 2 undecided; any other code is a caller misreading it`);
  assert(Array.isArray(lines) && lines.length > 0 && lines.every((line) => typeof line === "string" && line.length > 0), `stop carried ${JSON.stringify(lines)} as its message lines, and a stop that names nothing cannot be repaired`);
  const err = new Error(lines[0]);
  err.code = code;
  err.lines = lines;
  return err;
}

function undecided(why) {
  assert(typeof why === "string" && why !== "", `undecided was called with ${JSON.stringify(why)}, and an undecided refusal exists to say why; an empty reason turns a gate failure into a mystery`);
  const err = stop(2, [`guarddeletion-gate: undecided — ${why}`, "  The act is refused, not skipped; fix the gate's inputs and retry."]);
  assert(err.code === 2 && Array.isArray(err.lines) && err.lines.length === 2, `undecided built ${JSON.stringify({ code: err.code, lines: err.lines })}, and the caller writes exactly the two lines it was handed`);
  return err;
}

function git(cwd, args) {
  assert(typeof cwd === "string" && cwd !== "", `git ran in ${JSON.stringify(cwd)}, and a gate that does not know its repository judges nothing`);
  assert(Array.isArray(args) && args.length > 0 && args.every((arg) => typeof arg === "string"), `git ran ${JSON.stringify(args)}, and a non-text argument would hand spawn a value it cannot pass to the process`);
  const done = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (done.error || done.status !== 0) {
    throw undecided(`git ${args.join(" ")} failed in ${cwd}: ${done.error?.message ?? done.stderr.trim()}`);
  }
  assert(typeof done.stdout === "string", `git ${args.join(" ")} in ${cwd} answered on stdout with ${typeof done.stdout}, and the gate splits it as text`);
  return done.stdout;
}

function judged(path) {
  assert(typeof path === "string" && path !== "", `judged was handed ${JSON.stringify(path)}, and an empty path is not a file this gate can name`);
  const isTest = path.endsWith(".test.mjs");
  const isGuard = path.startsWith("guards/");
  assert(isTest === path.endsWith(".test.mjs") && isGuard === path.startsWith("guards/"), `judged classified ${JSON.stringify(path)} as ${JSON.stringify({ isTest, isGuard })}, and a classification that disagrees with its own test is a bug in the predicate`);
  return isTest || isGuard;
}

function deletedPaths(cwd, diffArgs) {
  assert(Array.isArray(diffArgs) && diffArgs.length > 0, `deletedPaths diffed ${JSON.stringify(diffArgs)}, and an empty diff judges no deletion`);
  const out = git(cwd, [...diffArgs, "-z", "--name-only", "-M", "--diff-filter=D"]);
  const paths = out.split("\0").filter((path) => path !== "" && judged(path));
  assert(Array.isArray(paths) && paths.every((path) => typeof path === "string"), `deletedPaths produced ${JSON.stringify(paths)} for ${JSON.stringify(diffArgs)}, and the caller iterates it as text`);
  return paths;
}

function acknowledged(message, path) {
  assert(typeof message === "string", `acknowledged judged a message of type ${typeof message}, and a non-text message acknowledges nothing`);
  assert(typeof path === "string" && path !== "", `acknowledged judged ${JSON.stringify(path)}, and an empty path is not a deletion`);
  if (message.includes(basename(path))) return true;
  return [...message.matchAll(TRAILER_RE)].some((trailer) => trailer[1].includes(path));
}

function refusalLines(findings) {
  assert(Array.isArray(findings), `refusalLines was handed ${typeof findings} findings, and the caller counts them`);
  assert(findings.every((finding) => typeof finding === "string" && finding.length > 0), `a refusal finding that is not non-empty text prints where the deleted file belongs; the offender is ${JSON.stringify(findings.find((finding) => typeof finding !== "string" || finding.length === 0))}`);
  const lines = ["guarddeletion-gate: refused — the commit deletes a test or guard file without naming it:"];
  for (const finding of findings) lines.push(`  ${finding}`);
  lines.push("  rule: a commit that deletes a *.test.mjs file or any file under guards/ names each deleted path by basename in its message, or carries a Removes-guard: <path>: <reason> trailer");
  lines.push("  escapes: name the file or add the trailer and retry; --no-verify is git's own escape for a deliberately manual commit");
  return lines;
}

function readStdinMessage() {
  const message = readFileSync(0, "utf8");
  assert(typeof message === "string", `the hook handed the message on stdin as ${typeof message}, and the acknowledgement is judged as text`);
  assert(message.trim() !== "", "the hook handed an empty message on stdin, and an empty message acknowledges no deletion; the deletion stays undecided");
  return message;
}

function mergeHead(cwd) {
  assert(typeof cwd === "string" && cwd !== "", `mergeHead ran in ${JSON.stringify(cwd)}, and a merge's second parent belongs to one repository`);
  const done = spawnSync("git", ["rev-parse", "-q", "--verify", "MERGE_HEAD"], { cwd, encoding: "utf8" });
  assert(!done.error, `mergeHead could not ask git about MERGE_HEAD in ${cwd}: ${done.error?.message}`);
  assert(done.status === 0 || done.status === 1, `git rev-parse MERGE_HEAD answered with status ${done.status} in ${cwd}, and only status 1 (no merge in progress) is an answer this gate reads`);
  const sha = done.stdout.trim();
  assert(sha === "" || /^[0-9a-f]{7,40}$/.test(sha), `MERGE_HEAD held ${JSON.stringify(sha)}, and a merge's second parent is a commit sha or nothing`);
  return done.status === 0 ? sha : null;
}

function judgeStaged(cwd) {
  assert(typeof cwd === "string" && cwd !== "", `judgeStaged ran in ${JSON.stringify(cwd)}, and the staged index belongs to one repository`);
  const message = readStdinMessage();
  const deleted = deletedPaths(cwd, ["diff", "--cached"]);
  const parent = mergeHead(cwd);
  const resolution = parent === null ? deleted : deleted.filter((path) => deletedPaths(cwd, ["diff", "--cached", parent]).includes(path));
  const findings = resolution.filter((path) => !acknowledged(message, path)).map((path) => `path: ${path}`);
  assert(Array.isArray(findings), `judgeStaged produced ${typeof findings} findings, and the caller counts them`);
  if (findings.length > 0) throw stop(1, refusalLines(findings));
}

function checkRange(cwd, base, head) {
  assert(typeof base === "string" && base !== "", `checkRange was handed the base ${JSON.stringify(base)}, and a range without a base judges every commit ever made`);
  assert(typeof head === "string" && head !== "", `checkRange was handed the head ${JSON.stringify(head)}, and a push refuses nothing when the pushed tip is unknown`);
  git(cwd, ["rev-parse", "--verify", "-q", `${base}^{commit}`]);
  git(cwd, ["rev-parse", "--verify", "-q", `${head}^{commit}`]);
  const commits = git(cwd, ["rev-list", "--no-merges", `${base}..${head}`]).split("\n").filter(Boolean);
  const findings = [];
  for (const sha of commits) {
    const message = git(cwd, ["show", "-s", "--format=%B", sha]);
    for (const path of deletedPaths(cwd, ["show", "--format=", "--name-only", "-r", sha])) {
      if (!acknowledged(message, path)) findings.push(`path: ${path} (commit ${sha})`);
    }
  }
  assert(Array.isArray(findings), `checkRange produced ${typeof findings} findings, and the caller counts them`);
  if (findings.length > 0) throw stop(1, refusalLines(findings));
}

function usageLines() {
  const lines = [
    "usage: node guarddeletiongate.mjs check --staged --message-stdin | check --base <ref> --head <ref>",
    "exit 0 — no unacknowledged deletion; 1 — unacknowledged deletions named; 2 — usage or internal error",
  ];
  assert(lines.length > 0 && lines.every((line) => typeof line === "string" && line.length > 0), `usage writes its ${lines.length} lines to stderr; the offending line is ${JSON.stringify(lines.find((line) => typeof line !== "string" || line.length === 0))}`);
  assert(lines.some((line) => line.startsWith("exit 0")), `the usage text states the exit codes, starting with ${JSON.stringify(lines.find((line) => line.startsWith("exit 0")))}; the exit code is the caller's whole contract`);
  return lines;
}

function flagValue(rest, name) {
  assert(Array.isArray(rest) && rest.every((arg) => typeof arg === "string") && typeof name === "string", `flagValue parsed ${JSON.stringify([rest, name])}, and a non-text argument parses to nothing`);
  const at = rest.indexOf(name);
  if (at === -1) return null;
  const value = rest[at + 1];
  assert(typeof value === "string" || value.startsWith("--"), `flag ${name} in ${JSON.stringify(rest)} takes ${JSON.stringify(value)}, and a flag value that is neither text nor another flag is a malformed command line`);
  return value;
}

function judge(cwd, argv) {
  assert(typeof cwd === "string" && cwd !== "", `judge ran in ${JSON.stringify(cwd)}, and the gate judges one repository's index or range`);
  assert(Array.isArray(argv) && argv.every((arg) => typeof arg === "string"), `judge was handed ${JSON.stringify(argv)}, and a non-text argument parses to nothing`);
  const [mode, ...rest] = argv;
  const usageStop = stop(2, usageLines());
  if (mode !== "check") throw usageStop;
  const base = flagValue(rest, "--base");
  const head = flagValue(rest, "--head");
  if (base !== null || head !== null) {
    if (base === null || head === null) throw usageStop;
    return checkRange(cwd, base, head);
  }
  if (rest.includes("--message-stdin")) return judgeStaged(cwd);
  throw usageStop;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    judge(process.cwd(), process.argv.slice(2));
  } catch (err) {
    const lines = err.lines ?? [`guarddeletion-gate: undecided — ${err.message}`, "  The act is refused, not skipped; fix the gate's inputs and retry."];
    process.stderr.write(lines.join("\n") + "\n");
    process.exit(typeof err.code === "number" ? err.code : 2);
  }
}
