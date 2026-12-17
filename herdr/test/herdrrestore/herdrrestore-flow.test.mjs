import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync, utimesSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { PANE, SOURCE, AGENT, CONTAINER, sleep, awaitFrames, startHerdrrestoreFixture, report, isSessionFrame, connectAndReport } from "./herdrrestore-fixture.mjs";
import { sockDir } from "../../../harness/lib/sockroot.mjs";
const BROKER_SRC = resolve(import.meta.dirname, "..", "..", "src", "herdr-broker", "herdr-broker.mjs");

test("§4.3 session metadata flows AFTER the first accepted state report, host-path ref + sh -c argv", async () => {
  const mod = await import(BROKER_SRC);
  const ctx = await startHerdrrestoreFixture(mod, { hostDir: CONTAINER });
  try {
    writeFileSync(join(ctx.sessionsDir, "first.jsonl"), "{}\n");
    const sock = await connectAndReport(ctx);
    const [meta] = await awaitFrames(ctx.upstream.seen, isSessionFrame);
    assert.ok(meta, "a pane.report_agent_session must reach upstream");
    assert.deepEqual(
      {
        pane_id: meta.params.pane_id,
        source: meta.params.source,
        agent: meta.params.agent,
        seq_type: typeof meta.params.seq,
        agent_session_path: meta.params.agent_session_path,
        resume_argv: meta.params.resume_argv,
      },
      {
        pane_id: PANE,
        source: SOURCE,
        agent: AGENT,
        seq_type: "number",
        agent_session_path: join(ctx.sessionsDir, "first.jsonl"),
        resume_argv: [
          "sh",
          "-c",
          `docker start ${CONTAINER} >/dev/null 2>&1; docker exec -it -e TERM=xterm-256color -e COLORTERM=truecolor ${CONTAINER} pi --session /home/agent/workspace/.sandcastle/pi-sessions/first.jsonl || echo "re-run bin/tui.sh to restore the interactive session"`,
        ],
      },
      "the session metadata frame carries the pane identity, the host-side session ref and the sh -c argv in one shape",
    );
    assert.match(ctx.logLines.join("\n"), /RESUME session reported/, "the audit log records the report");
    sock.destroy();
  } finally {
    ctx.broker?.stop?.();
    ctx.cleanup();
    rmSync(ctx.dir, { recursive: true, force: true });
  }
});

test("§4.3 ordering: nothing before the pane is held, refresh on a newer session file", async () => {
  const mod = await import(BROKER_SRC);
  const ctx = await startHerdrrestoreFixture(mod, { hostDir: CONTAINER });
  try {
    writeFileSync(join(ctx.sessionsDir, "first.jsonl"), "{}\n");
    await sleep(250);
    assert.equal(ctx.upstream.seen.filter(isSessionFrame).length, 0, "no metadata before an accepted state report (herdr's resume_not_accepted rule)");
    const sock = await connectAndReport(ctx);
    const [held] = await awaitFrames(ctx.upstream.seen, isSessionFrame);
    assert.ok(held, "after the state report the metadata flows");
    sock.destroy();

    writeFileSync(join(ctx.sessionsDir, "second.jsonl"), "{}\n");
    const longPast = new Date(0);
    utimesSync(join(ctx.sessionsDir, "first.jsonl"), longPast, longPast);
    const [refreshed] = await awaitFrames(
      ctx.upstream.seen,
      (f) => isSessionFrame(f) && f.params.agent_session_path.endsWith("second.jsonl"),
      { timeoutMs: 3000 },
    );
    assert.ok(refreshed, "a newer session file triggers a refresh report");
    assert.match(ctx.logLines.join("\n"), /RESUME session observed: second\.jsonl/, "observation is logged");
  } finally {
    ctx.broker?.stop?.();
    ctx.cleanup();
    rmSync(ctx.dir, { recursive: true, force: true });
  }
});
