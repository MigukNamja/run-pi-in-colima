import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { sleep, talk, startHerdrbrokerFixture, hello, report, awaitUpstream, waitFor, CLIENT_SEQ } from "./herdrbroker-fixture.mjs";
import { sockDir } from "../../../harness/lib/sockroot.mjs";
const BROKER_SRC = resolve(import.meta.dirname, "..", "..", "src", "herdr-broker", "herdr-broker.mjs");

test("tier controls: pause holds allowed frames (hello still authenticates — the fork's redial must succeed), resume forwards the LATEST held frame with a fresh seq", async () => {
  const dir = sockDir("herdrbroker-");
  try {
    const mod = await import(BROKER_SRC);
    const { broker, upstream, logLines, cleanup } = await startHerdrbrokerFixture(mod);
    try {
      broker.pause();
      broker.pause();
      const r1 = await talk(broker.port, [hello(broker.token), report({ id: "p1", state: "working", seq: CLIENT_SEQ })], { timeoutMs: 600 });
      assert.equal(upstream.seen.length, 0, "held frames must not reach herdr.sock (the fallback tier is the single writer, §5.3)");
      assert.equal(r1.lines.length, 1, "only the hello ack is relayed — the held frame waits");
      assert.ok(logLines.some((l) => l.includes("HELD pane.report_agent")), "the hold is loud in the log");
      await talk(broker.port, [hello(broker.token), report({ id: "p2", state: "blocked", seq: CLIENT_SEQ })], { timeoutMs: 600 });
      assert.equal(upstream.seen.length, 0);
      broker.resume();
      broker.resume();
      await awaitUpstream(upstream, 1);
      assert.equal(upstream.seen.length, 1, "exactly ONE held frame forwards — the latest");
      assert.equal(upstream.seen[0].params.state, "blocked", "latest-wins: the second held state replaces the first");
      assert.ok(upstream.seen[0].params.seq > 1e12 && upstream.seen[0].params.seq < CLIENT_SEQ, "the resumed frame re-claims the broker's own ms-scale seq at forward time, not the client's (GT rule 3 across the hold)");
      assert.ok(logLines.some((l) => l.includes("broker tier PAUSED")), "pause is loud");
      assert.ok(logLines.some((l) => l.includes("broker tier RESUMED")), "resume is loud");
    } finally {
      broker.stop();
      cleanup();
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
});

test("#303: a displaced held frame is refused explicitly (superseded) — the displaced client gets an error frame, never silence", async () => {
  const dir = sockDir("herdrbroker-");
  try {
    const mod = await import(BROKER_SRC);
    const { broker, upstream, logLines, cleanup } = await startHerdrbrokerFixture(mod);
    try {
      broker.pause();
      const pa = talk(broker.port, [hello(broker.token), report({ id: "p1", state: "working", seq: CLIENT_SEQ })], { timeoutMs: 800, expect: 2 });
      assert.ok(
        await waitFor(() => logLines.some((l) => l.startsWith("HELD pane.report_agent "))),
        "p1's frame must be held before p2 connects — the displacement needs a held frame to displace",
      );
      const pb = talk(broker.port, [hello(broker.token), report({ id: "p2", state: "blocked", seq: CLIENT_SEQ })], { timeoutMs: 2500, expect: 2 });
      const ra = await pa;
      assert.equal(ra.lines.length, 2, "the displaced client gets the hello ack plus exactly one refusal frame");
      const refusal = JSON.parse(ra.lines[1]);
      assert.equal(refusal.id, "p1", "the refusal answers the displaced request's own id");
      assert.equal(refusal.error.code, "superseded");
      assert.equal(upstream.seen.length, 0, "neither held frame reaches herdr.sock");
      assert.ok(logLines.some((l) => l.includes("REJECTED pane.report_agent (superseded) id=p1")), "the displacement refusal is audited");
      assert.ok(logLines.some((l) => l.startsWith("HELD pane.report_agent ")), "the surviving hold is still audited");
      broker.resume();
      await awaitUpstream(upstream, 1);
      assert.equal(upstream.seen[0].params.state, "blocked", "latest-wins holds: the surviving frame forwards on resume");
      const rb = await pb;
      assert.equal(rb.lines.length, 2, "the surviving client gets the hello ack plus the relayed upstream ack");
      assert.equal(JSON.parse(rb.lines[1]).id, "p2");
    } finally {
      broker.stop();
      cleanup();
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
});

test("#303: pausing with a held frame outstanding refuses that client (paused) — the hold never outlives the pause", async () => {
  const dir = sockDir("herdrbroker-");
  try {
    const mod = await import(BROKER_SRC);
    const { broker, upstream, logLines, cleanup } = await startHerdrbrokerFixture(mod);
    try {
      broker.pause();
      const ph = talk(broker.port, [hello(broker.token), report({ id: "h1", state: "working", seq: CLIENT_SEQ })], { timeoutMs: 800, expect: 2 });
      await sleep(150);
      assert.equal(upstream.seen.length, 0, "the frame is held, not forwarded");
      broker.pause();
      const rh = await ph;
      assert.equal(rh.lines.length, 2, "the held client gets the hello ack plus exactly one refusal frame");
      const refusal = JSON.parse(rh.lines[1]);
      assert.equal(refusal.id, "h1", "the refusal answers the held request's own id");
      assert.equal(refusal.error.code, "paused");
      assert.ok(logLines.some((l) => l.includes("REJECTED pane.report_agent (paused) id=h1")), "the pause refusal is audited");
      assert.equal(upstream.seen.length, 0, "the refused frame never forwards");
      broker.resume();
      await sleep(80);
      assert.equal(upstream.seen.length, 0, "resume with an emptied hold forwards nothing");
    } finally {
      broker.stop();
      cleanup();
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
});
