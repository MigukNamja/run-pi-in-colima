/**
 * Seam: launcher-owned start and terminal ISSUE lines (#885) — every picked ticket leaves one start per attempt and exactly one terminal line per start, on every exit path, rendered by the decorator and admitted by the console filter.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fixture, fakeGh, fakeRun, runQ } from "./afkqueue-helpers.mjs";
import { beginTicket, endTicket, failOpen, flushOpen, noteModelMarkers } from "../../src/afkq/afkq-banner.mjs";
import { guardedTicketLoop } from "../../src/afkq/afkq-loop.mjs";

const AWK = resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "afklog.awk");
const awk = (input, ...mode) => spawnSync("awk", [...mode, "-f", AWK], { input, encoding: "utf8" }).stdout;
const log = (err) => awk(err);
const consoleView = (err) => awk(log(err), "-v", "mode=console");
const issueLines = (text) => text.split("\n").filter((l) => /^[▶✓✔⏸✘◌] ISSUE #/.test(l));

function assertPaired(text) {
  const open = new Map();
  for (const l of issueLines(text)) {
    const [, glyph, n] = /^(.) ISSUE #(\d+)/.exec(l);
    if (glyph === "▶") {
      assert.equal(open.get(n) ?? 0, 0, `#${n} started twice without a terminal line:\n${text}`);
      open.set(n, 1);
    } else {
      assert.equal(open.get(n), 1, `#${n} has a terminal line without an open start:\n${text}`);
      open.set(n, 0);
    }
  }
  assert.deepEqual([...open].filter(([, v]) => v === 1), [], `a start was left unmatched:\n${text}`);
}

async function drive({ setup = () => {}, run, issues = [{ number: 900, title: "the ticket" }], ...opts }) {
  const h = fixture();
  try {
    setup(h);
    const gh = fakeGh({ issues, ...opts.gh });
    const { r, err, out } = await runQ(h, { gh, run: run ?? fakeRun(h, [], []), maxTickets: 1, ...opts.q });
    return { r, err, out, gh };
  } finally {
    h.cleanup();
  }
}

test("#885: a ticket closed at pick gets a start and a ✓ already-landed line in the log and on the console", async () => {
  const { err } = await drive({ setup: (h) => h.commitMain("#900: done") });
  for (const view of [log(err), consoleView(err)]) {
    assert.deepEqual(issueLines(view), ["▶ ISSUE #900 : the ticket", "✓ ISSUE #900 : the ticket — already landed, closed at pick"]);
  }
});

test("#885: a landed-but-ambiguous ticket relabeled ready-for-human gets a start and a ⏸ line", async () => {
  const { err } = await drive({ setup: (h) => h.commitMain("#900: done"), gh: { comments: [{ number: 900, body: "review: unavailable — x" }] } });
  const lines = issueLines(consoleView(err));
  assert.equal(lines[0], "▶ ISSUE #900 : the ticket");
  assert.match(lines[1], /^⏸ ISSUE #900 : the ticket — relabeled ready-for-human \(an agent note records `review: unavailable`\)$/);
  assert.equal(lines.length, 2);
});

test("#885: a closed-at-pick umbrella gets a start and a ✓ every-child-done line", async () => {
  const child = (number) => ({ number, title: `c${number}`, body: "Part of #900\n", state: "CLOSED", stateReason: "COMPLETED", closedAt: "2026-05-01" });
  const { err } = await drive({ gh: { children: [child(901)] }, setup: (h) => h.commitMain("#901: one") });
  assert.deepEqual(issueLines(log(err)), ["▶ ISSUE #900 : the ticket", "✓ ISSUE #900 : the ticket — every child done"]);
});

test("#885: a session killed with no marker yields a start and a ✘ line, and each retry attempt pairs its own", async () => {
  const run = async () => { throw new Error("the silence watchdog killed the session"); };
  const { err } = await drive({ run, q: { sessionRetries: 1 } });
  assertPaired(log(err));
  const lines = issueLines(consoleView(err));
  assert.equal(lines.length, 4);
  assert.equal(lines[0], "▶ ISSUE #900 : the ticket");
  assert.match(lines[1], /^✘ ISSUE #900 : the ticket — run rejected \(attempt 1\/2\), retrying$/);
  assert.equal(lines[2], "▶ ISSUE #900 : the ticket — attempt 2/2");
  assert.match(lines[3], /^✘ ISSUE #900 : the ticket — run rejected$/);
});

test("#885: a landed ticket shows one start and one ✓ — the launcher's own close marker is the terminal line", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 900, title: "the ticket" }] });
    const run = async () => { h.commitStaging("#900: work"); return { iterations: [{ sessionId: "s" }] }; };
    const { err, out } = await runQ(h, { gh, run, maxTickets: 1 });
    const map = join(mkdtempSync(join(tmpdir(), "banners-")), "titles.tsv");
    writeFileSync(map, "900\tthe ticket\n");
    const text = awk(err + out, "-v", `titlemap=${map}`);
    assert.deepEqual(issueLines(text), ["▶ ISSUE #900 : the ticket", "✓ ISSUE #900 : the ticket"]);
    assertPaired(text);
  } finally {
    h.cleanup();
  }
});

test("#885: a session that commits nothing ends ⏸ skipped, never an unmatched start", async () => {
  const run = async () => ({ iterations: [{ sessionId: "s" }] });
  const { err } = await drive({ run });
  assert.deepEqual(issueLines(log(err)), ["▶ ISSUE #900 : the ticket", "⏸ ISSUE #900 : the ticket — commented, skipped"]);
});

test("#885: a ticket relabeled before its session starts gets a start and a ⏸ line", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 900, title: "the ticket" }] });
    let first = true;
    const wrapped = async (args) => {
      if (args[0] === "issue" && args[1] === "view" && args.includes("labels,state")) {
        if (first) { first = false; return JSON.stringify({ state: "OPEN", labels: [{ name: "ready-for-human" }] }); }
      }
      return gh(args);
    };
    Object.assign(wrapped, gh);
    const { err } = await runQ(h, { gh: wrapped, run: fakeRun(h, [], []), maxTickets: 1 });
    assert.match(issueLines(log(err)).at(-1), /^⏸ ISSUE #900 : the ticket — skipped, no longer ready-for-agent/);
    assertPaired(log(err));
  } finally {
    h.cleanup();
  }
});

const sink = () => ({ text: "", write(t) { this.text += t; } });
const fresh = () => ({ state: { landed: new Set(), staged: new Set() }, errOut: sink() });

test("#885: the exit flush closes every still-open start — ✓ if it landed, ◌ with the reason otherwise — and a closed ticket is never doubled", () => {
  const { state, errOut } = fresh();
  for (const n of [1, 2, 3, 4]) beginTicket({ state, errOut, n, title: `t${n}` });
  state.landed.add(2);
  state.staged.add(3);
  endTicket({ state, errOut, n: 4, glyph: "✓" });
  assert.equal(endTicket({ state, errOut, n: 4, glyph: "✘" }), false);
  flushOpen({ state, errOut, stopReason: "AFK_MAX_MINUTES budget reached" });
  const text = log(errOut.text);
  assertPaired(text);
  assert.match(text, /✓ ISSUE #2 : t2\n/);
  assert.match(text, /◌ ISSUE #3 : t3 — not finished \(its commits sit on afk\/staging, not on main\)/);
  assert.match(text, /◌ ISSUE #1 : t1 — not finished \(AFK_MAX_MINUTES budget reached\)/);
  assert.equal(issueLines(consoleView(errOut.text)).length, 8, "the console admits ◌ lines");
});

test("#885: a model-printed ⏸ or ✘ marker for the open ticket suppresses the launcher's own terminal line", () => {
  const { state, errOut } = fresh();
  beginTicket({ state, errOut, n: 7, title: "t7" });
  noteModelMarkers(state, { type: "raw", line: JSON.stringify({ text: "AFK✘ #7 failed" }) });
  endTicket({ state, errOut, n: 7, glyph: "✘", detail: "the session failed" });
  assert.deepEqual(issueLines(log(errOut.text)), ["▶ ISSUE #7 : t7"]);
  beginTicket({ state, errOut, n: 8, title: "t8" });
  noteModelMarkers(state, { text: "AFK✘ #7 failed" });
  endTicket({ state, errOut, n: 8, glyph: "✘", detail: "x" });
  assert.equal(issueLines(log(errOut.text)).length, 3, "a marker naming another ticket does not suppress this one");
});

test("#885: a crashed queue loop ends the open start with ✘ before the stop", async () => {
  const { state, errOut } = fresh();
  beginTicket({ state, errOut, n: 5, title: "t5" });
  const summary = { failed: 0 };
  const stop = async (reason, code) => ({ reason, code });
  await guardedTicketLoop({ state, summary, turn: {}, tickets: { value: 1 }, minutes: { value: 1 }, floor: null, night: {}, now: () => { throw new Error("clock broke"); }, ghFn: null, root: "/nonexistent", errOut, stop, outboxDir: "/nonexistent" });
  assert.match(issueLines(log(errOut.text)).at(-1), /^✘ ISSUE #5 : t5 — the queue loop crashed/);
  assert.equal(summary.failed, 1);
  failOpen({ state, errOut, detail: "again" });
  assertPaired(log(errOut.text));
});
