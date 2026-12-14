import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { evidenceFor, streamWatch, watchdogArtifactPath } from "../../src/watchdogevidence.mjs";
import { scrubSecrets, watchdogNote } from "../../src/watchdogreport.mjs";

const REJECTED = { message: "Agent idle for 600 seconds without emitting any output" };
const GITHUB_TOKEN = ["ghp_", "a".repeat(36)].join("");
const ACCESS_KEY = ["AKIA", "ABCDEFGHIJKLMNOP"].join("");

test("the watch counts the execs it has open and reports them so a close knows whether to sample", () => {
  let clock = 1_000;
  const watch = streamWatch({ now: () => clock });
  assert.equal(watch.activeExec(), 0);
  watch.execStarted();
  watch.execStarted();
  assert.equal(watch.activeExec(), 2);
  watch.execSettled();
  assert.equal(watch.activeExec(), 1);
  watch.execSettled();
  watch.execSettled();
  assert.equal(watch.activeExec(), 0);
  assert.equal(clock, 1_000);
});

test("the watch keeps the last tool call the runner streamed and dates it on the stream clock", () => {
  let clock = 5_000;
  const watch = streamWatch({ now: () => clock });
  watch.event({ type: "toolCall", name: "bash", args: "npm test" });
  assert.equal(watch.events, 1);
  assert.equal(watch.lastToolCall.name, "bash");
  assert.equal(watch.lastToolCall.args, "npm test");
  assert.equal(watch.lastToolCall.at, 5_000);
  watch.line();
  assert.equal(watch.lastStreamAt, 5_000);
  clock = 9_000;
  watch.event({ type: "other" });
  assert.equal(watch.events, 2);
  assert.equal(watch.lastToolCall.name, "bash");
  assert.equal(watch.lastStreamAt, 5_000);
});

test("scrubSecrets hides the token shapes that must not reach the ticket comment and leaves the rest", () => {
  assert.equal(scrubSecrets(`key ${GITHUB_TOKEN} end`), "key [redacted] end");
  assert.equal(scrubSecrets(`--token=***`), "--token=[redacted]");
  assert.equal(scrubSecrets(ACCESS_KEY), "[redacted]");
  assert.equal(scrubSecrets("npm run verify"), "npm run verify");
  assert.equal(scrubSecrets(undefined), "");
});

test("the note names the last tool call the watch recorded and carries it through scrubSecrets", () => {
  const watch = streamWatch({ now: () => 4_000 });
  watch.event({ type: "toolCall", name: "bash", args: `curl -H 'Authorization: Bearer ${GITHUB_TOKEN}'` });
  const evidence = evidenceFor({ watch, rejected: REJECTED, now: () => 64_000, ticket: 700 });
  const note = watchdogNote({ evidence });
  assert.match(note, /bash\(curl -H 'Authorization: Bearer \[redacted\]'\)/);
  assert.match(note, /#700/);
  assert.equal(note.includes(GITHUB_TOKEN), false);
});

test("the evidence carries the tool call's own name and arguments, not the watch's placeholder", () => {
  let clock = 7_000;
  const watch = streamWatch({ now: () => clock });
  watch.event({ type: "toolCall", name: "edit", args: "watchdogproc.mjs" });
  clock = 20_000;
  watch.event({ type: "toolCall", name: "bash", args: "npm run verify" });
  const evidence = evidenceFor({ watch, rejected: REJECTED, now: () => 67_000, ticket: 700 });
  assert.equal(evidence.lastToolCall.name, "bash");
  assert.equal(evidence.lastToolCall.args, "npm run verify");
  assert.equal(evidence.lastToolCall.at, new Date(20_000).toISOString());
  assert.equal(evidence.lastEventAt, new Date(20_000).toISOString());
});

test("the evidence dates the last stream line from the clock the watch stamped it on", () => {
  let clock = 10_000;
  const watch = streamWatch({ now: () => clock });
  watch.line();
  clock = 40_000;
  const evidence = evidenceFor({ watch, rejected: REJECTED, now: () => 70_000, ticket: 700 });
  assert.equal(evidence.lastLineAt, new Date(10_000).toISOString());
  assert.equal(evidence.idleSecs, 60);
  watch.line();
  const later = evidenceFor({ watch, rejected: REJECTED, now: () => 70_000, ticket: 700 });
  assert.equal(later.idleSecs, 30, "the idle window runs from the newest line, not the first one");
});

test("the artifact path is named from the evidence stamp and filed under the run tree", () => {
  const root = mkdtempSync(join(tmpdir(), "afkwatchdogB-ev-"));
  try {
    const watch = streamWatch({ now: () => 1_000 });
    const evidence = evidenceFor({ watch, rejected: REJECTED, now: () => 61_000, ticket: 700 });
    const path = watchdogArtifactPath({ evidence, root });
    assert.equal(path.startsWith(join(root, ".sandcastle", "logs")), true);
    assert.match(path, /watchdog-.*-#700\.json$/);
    const unticketed = evidenceFor({ watch, rejected: REJECTED, now: () => 61_000, ticket: null, mode: "review" });
    assert.match(watchdogArtifactPath({ evidence: unticketed, root }), /-review\.json$/);
    const dotted = evidenceFor({ watch, rejected: REJECTED, now: () => 61_000, ticket: null, mode: "a.b" });
    assert.match(watchdogArtifactPath({ evidence: dotted, root }), /watchdog-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-a\.b\.json$/, "the stamp's colons are flattened so the file name stays one word a reader can split");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the evidence truncates the tool call record so a huge argument cannot bloat the ticket comment", () => {
  const watch = streamWatch({ now: () => 7_000 });
  watch.event({ type: "toolCall", name: "x".repeat(200), args: "y".repeat(2000) });
  const evidence = evidenceFor({ watch, rejected: REJECTED, now: () => 67_000, ticket: 700 });
  assert.equal(evidence.lastToolCall.name.length, 40);
  assert.equal(evidence.lastToolCall.args.length, 160);
  assert.equal(evidence.lastToolCall.args, `${"y".repeat(159)}…`);
  assert.equal(evidence.lastToolCall.name, `${"x".repeat(39)}…`);
});
