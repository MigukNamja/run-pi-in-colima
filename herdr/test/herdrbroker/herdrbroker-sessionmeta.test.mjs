import { test } from "node:test";
import assert from "node:assert/strict";
import { sleep, waitFor, report, awaitUpstream } from "./herdrbroker-fixture.mjs";
import { holdAckScenario } from "./herdrbroker-restoreleg-fixture.mjs";

test("tier controls: pause between the session forward's send and its resolution — the late ack must not re-latch (the reclaimed tier re-reports after recovery)", async () => {
  const s = await holdAckScenario();
  try {
    await s.observeSession();
    await s.stateReport("a1", "working");
    await awaitUpstream(s, 2);
    assert.equal(s.metaFrames().length, 1, "the accepted state report installed authority → metadata forwarded");
    s.broker.pause();
    await sleep(60);
    assert.equal(
      s.seen.length,
      2,
      "no forward may fire after the release — the metadata write is synchronous with the gate, only the ack crosses it",
    );
    s.releaseAck();
    assert.ok(
      await waitFor(() => s.logLines.some((l) => l.includes("latch dropped"))),
      "the late ack resolves and is loud — dropped, not re-latched (§5.2/§5.3)",
    );
    assert.equal(s.metaFrames().length, 1, "the resolution sends nothing upstream");
    s.broker.resume();
    await sleep(80);
    assert.equal(s.metaFrames().length, 1, "resume alone must not re-report metadata — re-gated on pane authority");
    await s.stateReport("a2", "idle");
    await awaitUpstream(s, 4);
    assert.ok(s.metaFrames().length >= 2, "the reclaimed tier's resume metadata IS re-sent (a mid-flight re-latch would shadow it)");
    assert.match(s.metaFrames()[s.metaFrames().length - 1].params.agent_session_path, /only\.jsonl$/, "the re-report carries the same session");
  } finally {
    s.cleanup();
  }
});

test("tier controls: pause AND resume both land inside the session ack's window — the latch still drops (paused is false again at resolution; the release generation carries it)", async () => {
  const s = await holdAckScenario();
  try {
    await s.observeSession();
    await s.stateReport("a1", "working");
    await awaitUpstream(s, 2);
    assert.equal(s.metaFrames().length, 1, "the accepted state report installed authority → metadata forwarded");
    s.broker.pause();
    s.broker.resume();
    await sleep(40);
    assert.equal(s.seen.length, 2, "no forward may fire after the release");
    s.releaseAck();
    assert.ok(
      await waitFor(() => s.logLines.some((l) => l.includes("latch dropped"))),
      "the late ack is loud even when the tier already recovered (§5.2/§5.3)",
    );
    assert.equal(s.metaFrames().length, 1, "the resolution sends nothing upstream");
    await s.stateReport("a2", "idle");
    await awaitUpstream(s, 4);
    assert.ok(s.metaFrames().length >= 2, "the reclaimed tier's resume metadata IS re-sent despite the in-window pause+resume");
    assert.match(s.metaFrames()[s.metaFrames().length - 1].params.agent_session_path, /only\.jsonl$/, "the re-report carries the same session");
  } finally {
    s.cleanup();
  }
});

test("tier controls: pause + resume + a re-earning state report all land inside the session ack's window — the latch still drops and the session poll re-reports (#183)", async () => {
  const s = await holdAckScenario();
  try {
    await s.observeSession();
    await s.stateReport("a1", "working");
    await awaitUpstream(s, 2);
    assert.equal(s.metaFrames().length, 1, "the accepted state report installed authority → metadata forwarded");
    s.broker.pause();
    s.broker.resume();
    await s.stateReport("a2", "idle");
    await awaitUpstream(s, 3);
    assert.equal(s.metaFrames().length, 1, "the re-earn's own metadata flush is metaInFlight-gated — no second forward yet");
    s.releaseAck();
    assert.ok(
      await waitFor(() => s.logLines.some((l) => l.includes("latch dropped"))),
      "the late ack is loud even after a full in-window re-earn (§5.2/§5.3)",
    );
    assert.ok(
      await waitFor(() => s.metaFrames().length >= 2, { step: 10 }),
      "the session poll re-reports the reclaimed tier's resume metadata",
    );
    assert.match(s.metaFrames()[s.metaFrames().length - 1].params.agent_session_path, /only\.jsonl$/, "the re-report carries the same session");
  } finally {
    s.cleanup();
  }
});
