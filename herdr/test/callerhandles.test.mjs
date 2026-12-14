import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCaptured } from "../../harness/lib/runcaptured.mjs";
import { keysOf, collector, isRelease, isReport, ladderHarness, queueFixture } from "./callerhandles-fixture.mjs";
import { startHerdrBroker } from "../src/herdr-broker/herdr-broker.mjs";
import { startHerdrLadder, BROKER_SOURCE, FALLBACK_SOURCE } from "../src/herdr/herdr-ladder.mjs";
import { endOfRunSync } from "../../afk-run/src/afksync.mjs";

test("#421 startHerdrBroker: the decline resolves undefined — the caller's no-container branch, never a throw and never a partial handle", async () => {
  const logs = [];
  assert.equal(await startHerdrBroker({ socketPath: "", paneId: "pane-x", log: (l) => logs.push(l) }), undefined);
  assert.equal(await startHerdrBroker({ socketPath: join(tmpdir(), "callerhandles-absent.sock"), paneId: "", log: (l) => logs.push(l) }), undefined);
  assert.equal(await startHerdrBroker(), undefined);
  assert.ok(logs.filter((l) => l.includes("FAIL CLOSED")).length >= 2, "each declined start is loud, not silent");
});

test("#421 startHerdrBroker: the resolved handle carries exactly the eight keys tui.mts forwards and the ladder consumes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "callerhandles-broker-"));
  try {
    const broker = await startHerdrBroker({
      socketPath: join(dir, "absent-upstream.sock"),
      paneId: "pane-x",
      log: () => {},
    });
    assert.ok(broker, "the promise resolves only once the listener is up — callers await it before the container exists");
    assert.deepEqual(keysOf(broker), ["addr", "isListening", "pause", "port", "rebind", "resume", "stop", "token"]);
    assert.equal(typeof broker.port, "number");
    assert.ok(broker.port > 0, "the bind is ephemeral");
    assert.equal(broker.addr, `192.168.5.2:${broker.port}`, "addr = <dialHost>:<port> — HERDR_BROKER_ADDR's exact value");
    assert.match(broker.token, /^[0-9a-f]{64}$/, "the token is 32 random bytes, hex — HERDR_BROKER_TOKEN's exact shape");
    for (const name of ["pause", "resume", "rebind", "stop"]) {
      assert.equal(typeof broker[name], "function", `${name} is a function on the live handle, not a snapshot value`);
    }
    assert.equal(broker.isListening(), true, "isListening reads live state — true at resolve");
    broker.stop();
    assert.equal(broker.isListening(), false, "stop tears the listener down and the handle reads it");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#421 startHerdrLadder: the handle is exactly three live functions — tier reads, engageFallback mutates (a trigger, never a reporter), stop releases both sources", () => {
  const { events, opts } = ladderHarness({
    broker: {
      pause() {
        events.push("pause");
      },
      resume() {
        events.push("resume");
      },
      isListening() {
        return true;
      },
      async rebind() {
        return true;
      },
    },
  });
  const handle = startHerdrLadder(opts);
  try {
    assert.deepEqual(keysOf(handle), ["engageFallback", "stop", "tier"]);
    for (const name of ["engageFallback", "stop", "tier"]) {
      assert.equal(typeof handle[name], "function", `${name} is a function on the live handle`);
    }
    assert.equal(handle.tier(), "broker", "tier() is the zero-arg state reader");
    const before = handle.tier();
    assert.equal(handle.engageFallback(), undefined, "the engage trigger returns nothing — its effect is the tier mutation, never a reported value");
    assert.equal(handle.tier(), "fallback");
    assert.notEqual(before, handle.tier());
    assert.equal(events[0], "pause", "the quiescent handover begins with the broker paused");
    const releaseBroker = events.findIndex((e) => isRelease(e, BROKER_SOURCE));
    const reportFallback = events.findIndex((e) => isReport(e, FALLBACK_SOURCE));
    assert.ok(releaseBroker > -1 && releaseBroker < reportFallback, "the broker source is released before the first fallback report");
    const eventsBeforeRefire = events.length;
    handle.engageFallback("channel-marker");
    assert.equal(handle.tier(), "fallback", "re-firing the one-way door is a no-op");
    assert.equal(events.length, eventsBeforeRefire, "a no-op engage sends nothing");
  } finally {
    handle.stop();
  }
  assert.ok(events.some((e) => isRelease(e, BROKER_SOURCE)), "stop releases the broker source");
  assert.ok(events.some((e) => isRelease(e, FALLBACK_SOURCE)), "stop releases the fallback source (rows are sticky; per-pane agent slot)");
  assert.equal(handle.tier(), "fallback", "tier() stays readable after stop");
});

test("#421 startHerdrLadder: no broker — the fallback tier runs from t0 and engageFallback without a broker is a no-op", () => {
  const { events, opts } = ladderHarness();
  const handle = startHerdrLadder(opts);
  try {
    assert.equal(handle.tier(), "fallback", "tier() reads fallback immediately, before any poll");
    assert.ok(events.some((e) => isReport(e, FALLBACK_SOURCE)), "the construction-time state report goes out under the fallback source");
    handle.engageFallback();
    assert.equal(handle.tier(), "fallback", "engage without a broker cannot change the tier");
  } finally {
    handle.stop();
  }
});

test("#421 endOfRunSync: nothing to sync is exactly {outcome: 'nothing-to-sync', kind: null, deleted: false, commits: 0, detail: null}", async () => {
  const h = queueFixture();
  try {
    const r = await endOfRunSync({ repoRoot: h.dir, out: collector().stream });
    assert.deepEqual(r, { outcome: "nothing-to-sync", kind: null, deleted: false, commits: 0, detail: null });
  } finally {
    rmSync(h.dir, { recursive: true, force: true });
  }
});

test("#421 endOfRunSync: the synced shape the queue branches on — via ff, deleted only after the merge landed, and the onLanded hook's exact argument shape", async () => {
  const h = queueFixture();
  try {
    h.git(["checkout", "-q", "-b", "afk/staging"]);
    writeFileSync(join(h.dir, "work.txt"), "work\n");
    h.git(["add", "-A"]);
    h.git(["commit", "-q", "-m", "#99: staged work"]);
    h.git(["checkout", "-q", "main"]);
    const preMergeHead = h.git(["rev-parse", "HEAD"]);
    const stagingTip = h.git(["rev-parse", "afk/staging"]);
    const landed = [];
    const r = await endOfRunSync({
      repoRoot: h.dir,
      onLanded: (hook) => landed.push(hook),
      shapeGate: { argv: ["true"], timeoutSecs: 5 },
      suiteGate: { gitVersion: "git version 2.39.5", installArgv: [], testArgv: ["true"], captureArgv: ["node", "fake-capture.cjs"], timeoutSecs: 5 },
      out: collector().stream,
    });
    assert.deepEqual(keysOf(r), ["commits", "deleted", "detail", "head", "kind", "outcome", "preMergeHead", "rebaseFrom", "via"]);
    assert.equal(r.outcome, "synced");
    assert.equal(r.kind, null, "a synced boundary carries no refusal kind");
    assert.equal(r.via, "ff");
    assert.equal(r.rebaseFrom, null, "only the rebase landing carries the pre-rebase tip");
    assert.equal(r.deleted, true, "branch -d runs only after the merge landed (#162's ordering)");
    assert.equal(r.commits, 1);
    assert.equal(r.detail, null);
    assert.equal(r.preMergeHead, preMergeHead, "the hook receives the merge result — the only place it is known");
    assert.equal(r.head, stagingTip);
    assert.notEqual((await runCaptured("git", ["-C", h.dir, "rev-parse", "--verify", "--quiet", "afk/staging"])).status, 0, "the staging branch is deleted after the landing");
    assert.equal(landed.length, 1, "the closure hook fires exactly once");
    const hook = landed[0];
    assert.deepEqual(keysOf(hook), ["branch", "commits", "deleted", "head", "hostBranch", "out", "preMergeHead", "rebaseFrom", "via"]);
    assert.equal(hook.via, "ff");
    assert.equal(hook.rebaseFrom, null);
    assert.equal(hook.deleted, true);
    assert.equal(hook.commits, 1);
    assert.equal(hook.branch, "afk/staging");
    assert.equal(hook.hostBranch, "main");
    assert.equal(hook.head, stagingTip);
    assert.equal(hook.preMergeHead, preMergeHead);
    assert.equal(typeof hook.out.write, "function");
  } finally {
    rmSync(h.dir, { recursive: true, force: true });
  }
});

test("#421 endOfRunSync: the refusal shape — kind preflight, branch survives, the module's named repair in detail", async () => {
  const h = queueFixture();
  try {
    writeFileSync(join(h.dir, "base.txt"), "dirtied during the run\n");
    const errC = collector();
    const r = await endOfRunSync({ repoRoot: h.dir, out: errC.stream });
    assert.deepEqual(keysOf(r), ["commits", "deleted", "detail", "kind", "outcome", "repair"]);
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "preflight");
    assert.equal(r.deleted, false, "a refusal leaves the staging branch in place");
    assert.equal(r.commits, 0);
    assert.match(r.detail, /uncommitted changes/, "the named repair is relayed, never a bare refusal");
    assert.ok(errC.text().includes("uncommitted changes"), "the refusal guide reaches the caller's stream");
  } finally {
    rmSync(h.dir, { recursive: true, force: true });
  }
});
