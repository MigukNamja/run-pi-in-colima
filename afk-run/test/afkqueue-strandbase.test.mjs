/**
 * Seam: afkqueue's strand base and declined-park path (#877, #878, #879) — a retried ticket keeps its first-attempt start tip as the strand base,
 * a declined spent-budget park names its reason in the log, and the night stops instead of stacking more tickets on an unparkable strand.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BRANCH, fixture, fakeGh, fakeRun, runQ, reviewEvents, rawEvent } from "./afkqueue-helpers.mjs";
import { parkedBranches } from "../src/afkparked.mjs";
import { parkSpentStrand } from "../src/afkparkflow.mjs";
import { declineStopReason } from "../src/afkparkdecline.mjs";
import { absorbStartupOutcome } from "../src/afkq/afkq-startup.mjs";

const HOT = "src/hotspot.mjs";
const hotShape = { argv: ["sh", "-c", `git cat-file -e ${BRANCH}:${HOT} 2>/dev/null && { echo 'CRITICAL ${HOT}:12 fn_ccn CCN 25 (was 20)' >&2; exit 1; }; exit 0`], timeoutSecs: 5 };
const SESSION = { iterations: [{ sessionId: "s1" }] };

function seeded() {
  const h = fixture();
  h.git(["add", ".gitignore"]);
  h.git(["commit", "-q", "-m", "track the ignore file"]);
  return h;
}

function retriedRun(h, { attempt2 }) {
  let call = 0;
  return async ({ logging, prompt }) => {
    call++;
    if (call === 1) {
      logging.onAgentStreamEvent(rawEvent({ type: "message_update" }));
      h.commitStagingAt(HOT, "#877: hot", "export const a = 1;\n");
    } else {
      for (const event of reviewEvents()) logging.onAgentStreamEvent(event);
      if (call === 2 && !/#878/.test(prompt) && /ticket/i.test(prompt)) attempt2();
    }
    if (call > 2 && /#878/.test(prompt)) h.commitStagingAt("src/ok.mjs", "#878: ok", "export {};\n");
    return SESSION;
  };
}

test("#877 a retried ticket that commits nothing in attempt 2 still parks: the strand base is the first attempt's start tip", async () => {
  const h = seeded();
  try {
    const mainTip = h.rev("main");
    const gh = fakeGh({ issues: [{ number: 877, title: "hot" }, { number: 878, title: "ok" }] });
    const { r, err } = await runQ(h, { gh, run: retriedRun(h, { attempt2: () => {} }), unreviewed: true, sessionRetries: 1, shapeGate: hotShape });
    assert.notEqual(h.rev("afk/parked/877"), null, err);
    assert.equal(h.git(["rev-list", "--count", `${mainTip}..afk/parked/877`]), "1");
    assert.doesNotMatch(err, /not parked/);
    assert.match(err, /strand base recorded — #877 from (none|[0-9a-f]{7})/);
    assert.equal(r.exitCode, 0, err);
    assert.match(h.git(["log", "--format=%s", "main"]), /#878: ok/);
  } finally {
    h.cleanup();
  }
});

test("#877 a retry that commits in attempt 2 parks both attempts' commits under the one ticket", async () => {
  const h = seeded();
  try {
    const mainTip = h.rev("main");
    const gh = fakeGh({ issues: [{ number: 877, title: "hot" }, { number: 878, title: "ok" }] });
    const run = retriedRun(h, { attempt2: () => h.commitStagingAt(HOT, "#877: more", "export const a = 2;\n") });
    await runQ(h, { gh, run, unreviewed: true, sessionRetries: 1, shapeGate: hotShape });
    assert.equal(h.git(["rev-list", "--count", `${mainTip}..afk/parked/877`]), "2");
  } finally {
    h.cleanup();
  }
});

const quiet = () => ({ lines: [], write(s) { this.lines.push(s); } });

test("#878 a declined spent-budget park writes one line naming the verdict, both counts and the start tip; a successful park writes none", async () => {
  const h = seeded();
  try {
    const first = h.commitStaging("#877: earlier");
    const tip = h.commitStagingAt(HOT, "#877: hot", "export {};\n");
    const errOut = quiet();
    const state = { carriedFailures: 0, strand: { ticket: 877, startTip: tip } };
    const sync = { kind: "shape", detail: `CRITICAL ${HOT}:12 fn_ccn` };
    const res = await parkSpentStrand({ gh: fakeGh(), root: h.dir, state, sync, failures: 2, file: async () => null, errOut });
    assert.equal(res.decline.reason, "blame verdict inherited");
    const lines = errOut.lines.filter((l) => /not parked — repair budget spent/.test(l));
    assert.equal(lines.length, 1);
    assert.match(lines[0], new RegExp(`#877 not parked — repair budget spent, shape refusal, blame inherited, 1 refusal-named path\\(s\\), 0 path\\(s\\) in the session diff, start tip ${tip.slice(0, 7)}`));
    const okErr = quiet();
    const okState = { carriedFailures: 0, strand: { ticket: 877, startTip: first } };
    const parked = await parkSpentStrand({ gh: fakeGh(), root: h.dir, state: okState, sync, failures: 2, file: async () => null, errOut: okErr });
    assert.equal(parked.ticket, 877);
    assert.equal(okErr.lines.some((l) => /not parked — repair budget spent/.test(l)), false);
  } finally {
    h.cleanup();
  }
});

test("#879 a spent-budget refusal that cannot park stops the night: exit 1, ticket and kind in night.md, no further ticket, staging untouched", async () => {
  const h = seeded();
  try {
    const gh = fakeGh({ issues: [{ number: 877, title: "hot" }, { number: 878, title: "never reached" }] });
    const stack = () => { h.commitStaging("#700: foreign"); h.commitStagingAt(HOT, "#877: hot", "export const a = 1;\n"); };
    const run = fakeRun(h, [stack, () => h.commitStagingAt(HOT, "#877: repair", "export const a = 2;\n"), () => h.commitStagingAt(HOT, "#877: repair 2", "export const a = 3;\n")]);
    const before = () => h.rev(BRANCH);
    const { r, err } = await runQ(h, { gh, run, shapeGate: hotShape });
    assert.equal(r.exitCode, 1, err);
    assert.match(r.stopReason, /sync refused \(shape\) — #877's repair budget is spent and parking declined \(the strand also carries #700\)/);
    assert.equal(gh.edits.filter((e) => e.number === 878).length, 0);
    assert.deepEqual(parkedBranches(h.dir), []);
    assert.notEqual(before(), null);
    assert.equal(h.git(["rev-list", "--count", `main..${BRANCH}`]), "4");
    assert.equal(gh.creates.length, 1, "the merge-blocked bug is filed as before");
    assert.match(readFileSync(join(h.dir, ".sandcastle", "outbox", "night.md"), "utf8"), /stop: sync refused \(shape\) — #877's repair budget is spent and parking declined/);
  } finally {
    h.cleanup();
  }
});

test("#879 a refusal with the budget unspent still runs the repair session; one that parks does not stop", async () => {
  const h = seeded();
  try {
    const gh = fakeGh({ issues: [{ number: 877, title: "hot" }, { number: 878, title: "ok" }] });
    const prompts = [];
    const run = fakeRun(h, [() => h.commitStagingAt(HOT, "#877: hot", "export const a = 1;\n"), () => h.commitStagingAt(HOT, "#877: repair", "export const a = 2;\n"), () => h.commitStagingAt(HOT, "#877: repair 2", "export const a = 3;\n"), () => h.commitStagingAt("src/ok.mjs", "#878: ok", "export {};\n")], prompts);
    const { r, err } = await runQ(h, { gh, run, shapeGate: hotShape });
    assert.ok(prompts.length >= 3, err);
    assert.match(prompts[1], /repair session/);
    assert.notEqual(h.rev("afk/parked/877"), null, err);
    assert.match(h.git(["log", "--format=%s", "main"]), /#878: ok/);
    assert.doesNotMatch(r.stopReason ?? "", /parking declined/);
  } finally {
    h.cleanup();
  }
});

test("#879 a carried unparkable spent-budget strand stops the night at startup, before the first pick", () => {
  const h = seeded();
  try {
    h.commitStaging("#700: foreign");
    h.commitStagingAt(HOT, "#877: hot", "export {};\n");
    const errOut = quiet();
    const state = { strand: { ticket: 877, startTip: null }, carriedFailures: 2, lastRefusal: null, startupStop: null };
    const summary = { failed: 0 };
    const startup = { outcome: "refused", kind: "shape", detail: `CRITICAL ${HOT}:12 fn_ccn` };
    absorbStartupOutcome({ startup, state, summary, errOut, syncArgs: { repoRoot: h.dir } });
    assert.equal(state.startupStop.exitCode, 1);
    assert.match(state.startupStop.stopReason, /#877's repair budget is spent and parking declined \(the strand also carries #700\)/);
    assert.equal(summary.failed, 1);
    assert.equal(state.startupStop.stopReason, declineStopReason({ ticket: 877, kind: "shape", reason: "the strand also carries #700" }));
    const fresh = { ...state, startupStop: null, carriedFailures: 0 };
    absorbStartupOutcome({ startup, state: fresh, summary, errOut, syncArgs: { repoRoot: h.dir } });
    assert.equal(fresh.startupStop, null);
    assert.equal(fresh.pendingAbsorb, true);
  } finally {
    h.cleanup();
  }
});
