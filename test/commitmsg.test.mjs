/**
 * Seam: .githooks/commit-msg — the ticket-subject gate (#630). The closure
 * check (`.github/scripts/straggler-close.sh`) matches only a subject that
 * opens with `#<n>: `, so an agent commit whose subject carries the number
 * without the `#` lands invisibly and its ticket stays open (#627). This suite
 * drives the hook execFile-style against a temp message file with the
 * PI_CODING_AGENT marker set and unset, pinning a red case per rejectable
 * shape and a green case per sanctioned one, plus the property the refusal
 * must not grow: the hook reads the message file's first line and nothing else
 * (no network, no index, no branch), because `--no-verify` stays git's own
 * escape rather than one the hook reimplements.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const HOOK = join(ROOT, ".githooks", "commit-msg");
const STRAGGLER = join(ROOT, ".github", "scripts", "straggler-close.sh");

const RULE = "a ticket's commits carry #<n>: <what changed>";

function run(subject, env) {
  const dir = mkdtempSync(join(tmpdir(), "commitmsg-"));
  try {
    const file = join(dir, "COMMIT_EDITMSG");
    writeFileSync(file, `${subject}\n`);
    return spawnSync("bash", [HOOK, file], { cwd: ROOT, encoding: "utf8", env });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const agentEnv = () => ({ ...process.env, PI_CODING_AGENT: "true" });

function manualEnv() {
  const env = { ...process.env };
  delete env.PI_CODING_AGENT;
  return env;
}

const REJECTED = ["627: fix the thing", "627:fix the thing", "627 628: two tickets", "627, #628: mixed", "#627 628: mixed"];

const SANCTIONED = [
  "#627: fix the thing",
  "#627:fix the thing",
  "#627 #628: two tickets",
  "#627, #628: two tickets",
  "#627,#628: two tickets",
  "Merge branch 'main' into afk/staging",
  'Revert "#627: fix the thing"',
  "fixup! 627: fix the thing",
  "squash! 627: fix the thing",
  "docs: explain the closure rule",
  "3 bugs in the probe loop: fix them",
  "",
];

test("a subject that names a ticket without the '#' is refused, and the refusal teaches", () => {
  for (const subject of REJECTED) {
    const r = run(subject, agentEnv());
    assert.equal(r.status, 1, `"${subject}" must be refused: ${r.stderr}`);
    assert.ok(r.stderr.includes(subject), `the refusal must name the offending subject "${subject}": ${r.stderr}`);
    assert.ok(r.stderr.includes(RULE), `the refusal must state the rule "${RULE}": ${r.stderr}`);
    assert.ok(r.stderr.includes("rewrite the subject"), `the refusal must name the rewrite escape: ${r.stderr}`);
    assert.ok(r.stderr.includes("--no-verify"), `the refusal must name --no-verify as the manual escape: ${r.stderr}`);
  }
});

test("every sanctioned shape passes — merge, revert, fixup, no ticket, and every #-carrying form", () => {
  for (const subject of SANCTIONED) {
    const r = run(subject, agentEnv());
    assert.equal(r.status, 0, `"${subject}" must pass: ${r.stderr}`);
    assert.equal(r.stderr, "", `a passing subject must print nothing: ${r.stderr}`);
  }
});

test("a plain terminal commit is exempt by the marker, and an empty marker still gates (presence, not truthiness)", () => {
  const manual = run("627: fix the thing", manualEnv());
  assert.equal(manual.status, 0, `a commit with no PI_CODING_AGENT must be exempt: ${manual.stderr}`);
  const empty = run("627: fix the thing", { ...process.env, PI_CODING_AGENT: "" });
  assert.equal(empty.status, 1, "PI_CODING_AGENT set to the empty string is still a Pi session");
});

function stragglerNumbers(subject) {
  if (!/^#[0-9]+: ?/.test(subject)) return [];
  const head = subject.slice(0, subject.indexOf(":")).replace(/^#/, "");
  return /^[0-9]+$/.test(head) ? [head] : [];
}

test("a multi-ticket subject passes the hook, while the closure parser reads only the single leading #<n>", () => {
  const text = readFileSync(STRAGGLER, "utf8");
  assert.ok(
    text.includes('"#"[0-9]*": "*|"#"[0-9]*":"'),
    "the closure parser's first-match arm changed shape — the hook's green cases assume it reads a leading #<digits>: and nothing after the colon",
  );
  for (const subject of ["#627 #628: two tickets", "#627, #628: two tickets"]) {
    assert.equal(run(subject, agentEnv()).status, 0, `the hook must pass the multi-ticket subject "${subject}"`);
  }
  assert.deepEqual(stragglerNumbers("#627 #628: two tickets"), [], "the parser attributes a multi-ticket subject to no ticket at all");
  assert.deepEqual(stragglerNumbers("#627, #628: two tickets"), [], "the parser attributes a multi-ticket subject to no ticket at all");
  assert.deepEqual(stragglerNumbers("#627: one ticket"), ["627"], "a single-ticket subject is the parser's one match");
});

test("the hook reads the message file only — no network, no index, no branch — and is executable", () => {
  const text = readFileSync(HOOK, "utf8");
  for (const forbidden of [/\bgit\b/, /\bcurl\b/, /\bwget\b/, /\bnc\b/, /\bssh\b/, /\bfetch\b/]) {
    assert.ok(!forbidden.test(text), `the hook must not consult ${forbidden} — it judges the message file it is handed: ${text.match(forbidden)}`);
  }
  assert.ok(text.includes('"${1:-}"'), "the hook must take the message file as git's first argument");
  assert.ok((statSync(HOOK).mode & 0o111) !== 0, ".githooks/commit-msg must be executable — git runs it from core.hooksPath");
});
