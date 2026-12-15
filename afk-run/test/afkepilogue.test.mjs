import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EXIT_LANDING_REFUSED, REFUSED_MARKER, handoffBody, runEpilogue } from "../src/afkepilogue.mjs";
import { parkedStrandTickets } from "../src/afkparked-lib.mjs";
import { afkKnobs } from "../src/afkq/afkq-settings.mjs";

const ENV = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const git = (cwd, argv) => execFileSync("git", argv, { cwd, encoding: "utf8", env: ENV });
const sink = () => ({ text: "", write(s) { this.text += s; } });

function strand(subjects) {
  const dir = mkdtempSync(join(tmpdir(), "epilogue-"));
  git(dir, ["init", "-q", "-b", "main"]);
  writeFileSync(join(dir, "f"), "0");
  git(dir, ["add", "f"]);
  git(dir, ["commit", "-qm", "base"]);
  git(dir, ["checkout", "-qb", "afk/staging"]);
  subjects.forEach((s, i) => {
    writeFileSync(join(dir, "f"), String(i + 1));
    git(dir, ["commit", "-qam", s]);
  });
  git(dir, ["checkout", "-q", "main"]);
  return dir;
}

const refusal = { kind: "untraceable", detail: "untraceable: bin/x.sh — no tracer", repair: "a human lands it" };

test("#693: strand tickets come from the #<n>: subjects, deduped, in order", () => {
  const dir = strand(["#661: a", "#662: b", "#661: c", "no ticket"]);
  try {
    assert.deepEqual(parkedStrandTickets(dir, "HEAD", "afk/staging").tickets, [661, 662]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#693: the handoff body carries the refusal detail verbatim and two steps", () => {
  const body = handoffBody({ ...refusal, tickets: [661, 662] });
  assert.ok(body.includes("> untraceable: bin/x.sh — no tracer"));
  assert.ok(body.includes("#661, #662") && body.includes("a human lands it"));
  assert.match(body, /^1\. .*afksync\.sh --preflight/m);
  assert.match(body, /^2\. /m);
  assert.ok(!/^3\. /m.test(body));
});

test("#693: dry mode prints one handoff per strand ticket, posts nothing, writes the marker and distinguishes the exit code", async () => {
  const dir = strand(["#661: a", "#662: b"]);
  try {
    const calls = [];
    const out = sink();
    const code = await runEpilogue({ gh: async (a) => calls.push(a), root: dir, refusal, exitCode: 0, out, errOut: sink(), dry: true });
    assert.equal(code, EXIT_LANDING_REFUSED);
    assert.deepEqual(calls, []);
    assert.equal([...out.text.matchAll(/AFK handoff \(dry\) → #(\d+)/g)].map((m) => m[1]).join(), "661,662");
    assert.deepEqual(JSON.parse(readFileSync(join(dir, ".sandcastle", REFUSED_MARKER), "utf8")).tickets, [661, 662]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#693: live mode posts one comment per ticket; a failing post is reported, not thrown, and a non-zero exit stays", async () => {
  const dir = strand(["#7: a", "#8: b"]);
  try {
    const calls = [];
    const errOut = sink();
    await runEpilogue({ gh: async (a) => calls.push(a), root: dir, refusal, exitCode: 0, out: sink(), errOut, dry: false });
    assert.deepEqual(calls.map((a) => a.slice(0, 3)), [["issue", "comment", "7"], ["issue", "comment", "8"]]);
    const code = await runEpilogue({ gh: async () => { throw new Error("boom"); }, root: dir, refusal, exitCode: 1, out: sink(), errOut, dry: false });
    assert.equal(code, 1);
    assert.match(errOut.text, /posting the ready-for-human handoff failed \(boom\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#2114: the epilogue's dry run comes off the knobs record, and an unparseable knob is named", async () => {
  const dir = strand(["#661: a"]);
  try {
    const dryCalls = [];
    const dryOut = sink();
    const dryErr = sink();
    await runEpilogue({ gh: async (a) => dryCalls.push(a), root: dir, refusal, exitCode: 0, out: dryOut, errOut: dryErr, knobs: afkKnobs({ AFK_EPILOGUE_DRY: "1" }) });
    assert.deepEqual(dryCalls, []);
    assert.match(dryOut.text, /AFK handoff \(dry\) → #661/);
    assert.equal(dryErr.text, "");
    const liveCalls = [];
    const liveErr = sink();
    await runEpilogue({ gh: async (a) => liveCalls.push(a), root: dir, refusal, exitCode: 0, out: sink(), errOut: liveErr, knobs: afkKnobs({ AFK_EPILOGUE_DRY: "yes" }) });
    assert.deepEqual(liveCalls.map((a) => a.slice(0, 3)), [["issue", "comment", "661"]]);
    assert.match(liveErr.text, /AFK_EPILOGUE_DRY=yes is not 0 or 1/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#693: another refusal kind posts nothing and clears a stale marker", async () => {
  const dir = strand(["#7: a"]);
  try {
    await runEpilogue({ gh: async () => {}, root: dir, refusal, exitCode: 0, out: sink(), errOut: sink(), dry: true });
    assert.ok(existsSync(join(dir, ".sandcastle", REFUSED_MARKER)));
    const calls = [];
    const code = await runEpilogue({ gh: async (a) => calls.push(a), root: dir, refusal: { kind: "suite" }, exitCode: 0, out: sink(), errOut: sink(), dry: false });
    assert.equal(code, 0);
    assert.deepEqual(calls, []);
    assert.ok(!existsSync(join(dir, ".sandcastle", REFUSED_MARKER)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#693: a dirty worktree at run end gets a structured stash and the exit code stays green", async () => {
  const dir = strand(["#7: a"]);
  try {
    const errOut = sink();
    writeFileSync(join(dir, "f"), "stray");
    const code = await runEpilogue({ gh: async () => {}, root: dir, refusal: null, exitCode: 0, out: sink(), errOut, session: "s1" });
    assert.equal(code, 0);
    assert.equal(git(dir, ["status", "--porcelain", "--untracked-files=no"]).trim(), "");
    assert.match(git(dir, ["stash", "list"]), /pre-s1 stray tracked edits — not this session's ticket/);
    assert.match(errOut.text, /stashed tracked edits/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#1873: a worktree whose stash git refuses says so, and never claims the edits were stashed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "epilogue-"));
  git(dir, ["init", "-q", "-b", "main"]);
  writeFileSync(join(dir, "f"), "stray");
  git(dir, ["add", "f"]);
  try {
    const errOut = sink();
    const code = await runEpilogue({ gh: async () => {}, root: dir, refusal: null, exitCode: 0, out: sink(), errOut, session: "s1" });
    assert.equal(code, 0);
    assert.match(errOut.text, /stashing the tracked edits left in \S+ failed/);
    assert.match(errOut.text, /stash or commit them by hand/);
    assert.doesNotMatch(errOut.text, /stashed tracked edits/);
    assert.equal(git(dir, ["status", "--porcelain", "--untracked-files=no"]).trim(), "A  f");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
