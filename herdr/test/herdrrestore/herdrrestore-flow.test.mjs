import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PANE, SOURCE, AGENT, CONTAINER, sleep, awaitFrames, startBroker, report, isSessionFrame, connectAndReport } from "./herdrrestore-fixture.mjs";
const BROKER_SRC = resolve(import.meta.dirname, "..", "..", "src", "herdr-broker", "herdr-broker.mjs");

test("§4.3 session metadata flows AFTER the first accepted state report, host-path ref + sh -c argv", async () => {
  const modDir = mkdtempSync(join(tmpdir(), "herdrrestore-"));
  const mod = await import(BROKER_SRC);
  const ctx = await startBroker(mod, { hostDir: CONTAINER });
  try {
    writeFileSync(join(ctx.sessionsDir, "first.jsonl"), "{}\n");
    const sock = await connectAndReport(ctx);
    const [meta] = await awaitFrames(ctx.upstream.seen, isSessionFrame);
    assert.ok(meta, "a pane.report_agent_session must reach upstream");
    assert.equal(meta.params.pane_id, PANE, "pane forced to the TUI's pane");
    assert.equal(meta.params.source, SOURCE);
    assert.equal(meta.params.agent, AGENT);
    assert.equal(typeof meta.params.seq, "number", "seq rewritten at forward time");
    assert.ok(meta.params.agent_session_path.startsWith(ctx.sessionsDir), `agent_session_path is the HOST-side ref (got ${meta.params.agent_session_path})`);
    assert.match(meta.params.agent_session_path, /first\.jsonl$/, "the newest session file is the one mapped");
    assert.equal(meta.params.resume_argv[0], "sh");
    assert.equal(meta.params.resume_argv[1], "-c");
    assert.match(meta.params.resume_argv[2], new RegExp(`docker exec -it -e TERM=xterm-256color -e COLORTERM=truecolor ${CONTAINER}`), "the container id made it into the argv");
    assert.match(meta.params.resume_argv[2], /pi --session \/home\/agent\/workspace\/\.sandcastle\/pi-sessions\/first\.jsonl/, "the argv carries the IN-CONTAINER path");
    assert.match(ctx.logLines.join("\n"), /RESUME session reported/, "the audit log records the report");
    sock.destroy();
  } finally {
    ctx.broker?.stop?.();
    ctx.cleanup();
    rmSync(ctx.dir, { recursive: true, force: true });
    rmSync(modDir, { recursive: true, force: true });
  }
});

test("§4.3 ordering: nothing before the pane is held, refresh on a newer session file", async () => {
  const modDir = mkdtempSync(join(tmpdir(), "herdrrestore-"));
  const mod = await import(BROKER_SRC);
  const ctx = await startBroker(mod, { hostDir: CONTAINER });
  try {
    writeFileSync(join(ctx.sessionsDir, "first.jsonl"), "{}\n");
    await sleep(250);
    assert.equal(ctx.upstream.seen.filter(isSessionFrame).length, 0, "no metadata before an accepted state report (herdr's resume_not_accepted rule)");
    const sock = await connectAndReport(ctx);
    const [held] = await awaitFrames(ctx.upstream.seen, isSessionFrame);
    assert.ok(held, "after the state report the metadata flows");
    sock.destroy();

    writeFileSync(join(ctx.sessionsDir, "second.jsonl"), "{}\n");
    utimesSync(join(ctx.sessionsDir, "first.jsonl"), new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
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
    rmSync(modDir, { recursive: true, force: true });
  }
});
