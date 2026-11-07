import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { buildResumeArgv, sessionPaths, sessionPrefixHolds } from "./herdr-broker-resume.mjs";
import { frameAccepted } from "./herdr-broker-wire.mjs";

export function readContainerId(ctx) {
  try {
    const id = readFileSync(ctx.containerIdPath, "utf8").trim();
    return /^[0-9a-f]{12,64}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

function readLatestSessionFile(ctx) {
  try {
    let newest = null;
    let newestMtime = -1;
    for (const f of readdirSync(ctx.sessionsDir)) {
      if (!f.endsWith(".jsonl")) continue;
      const m = statSync(join(ctx.sessionsDir, f)).mtimeMs;
      if (m > newestMtime) {
        newestMtime = m;
        newest = f;
      }
    }
    return newest;
  } catch {
    return null;
  }
}

function resumePlan(ctx, session, reason) {
  const containerId = readContainerId(ctx);
  if (!containerId) {
    ctx.degradeOnce(
      "container-id",
      `RESUME DEGRADED: sandbox id file missing/invalid — session metadata not reported yet (${reason})`,
    );
    return null;
  }
  const paths = sessionPaths({
    hostSessionsDir: ctx.sessionsDir,
    sessionId: session,
    containerSessionDir: ctx.containerSessionDir,
  });
  if (!paths.ok) {
    ctx.degradeOnce("paths", `RESUME DEGRADED: ${paths.reason} — in-container restore disabled for this session`);
    ctx.reportedSession = session;
    return null;
  }
  const resume = buildResumeArgv({
    containerId,
    containerPath: paths.containerPath,
    term: ctx.term,
    colorterm: ctx.colorterm,
  });
  if (!resume.ok) {
    ctx.degradeOnce("argv", `RESUME DEGRADED: ${resume.reason} — in-container restore disabled for this session`);
    ctx.reportedSession = session;
    return null;
  }
  return { containerId, paths, resume };
}

async function sendResumeReport(ctx, session, plan, genAtClaim, reason) {
  const seq = ctx.nextSeq();
  const resp = await ctx.forwardUpstream({
    id: `broker-session:${seq}`,
    method: "pane.report_agent_session",
    params: {
      pane_id: ctx.paneId,
      source: ctx.source,
      agent: ctx.agent,
      seq,
      agent_session_path: plan.paths.hostPath,
      resume_argv: plan.resume.argv,
    },
  });
  const accepted = frameAccepted(resp);
  if (accepted && ctx.pauseGen !== genAtClaim) {
    ctx.log(
      "RESUME session ack arrived after the engage release — latch dropped, the restore leg re-reports after recovery (§5.2/§5.3)",
    );
  } else if (accepted) {
    ctx.reportedSession = session;
    ctx.log(
      `RESUME session reported: session=${session} container=${plan.containerId} seq=${seq} bytes=${plan.resume.bytes} (${reason})`,
    );
  } else {
    ctx.log(`RESUME session report DEFERRED (upstream error) seq=${seq} — retries on the session poll`);
  }
}

export async function reportSessionMeta(ctx, reason) {
  if (!ctx.resumeEnabled || !ctx.paneHeld || ctx.paused || ctx.metaInFlight) return;
  const session = ctx.observedSession;
  if (!session || session === ctx.reportedSession) return;
  const genAtClaim = ctx.pauseGen;
  ctx.metaInFlight = true;
  try {
    const plan = resumePlan(ctx, session, reason);
    if (!plan) return;
    await sendResumeReport(ctx, session, plan, genAtClaim, reason);
  } finally {
    ctx.metaInFlight = false;
  }
}

function sessionPoll(ctx) {
  try {
    const newest = readLatestSessionFile(ctx);
    if (newest && newest !== ctx.observedSession) {
      ctx.observedSession = newest;
      ctx.log(`RESUME session observed: ${newest} (host ${ctx.sessionsDir})`);
    }
    void reportSessionMeta(ctx, "session-poll");
  } catch {
  }
}

export function startResumeLeg(ctx) {
  ctx.reportSessionMeta = (reason) => reportSessionMeta(ctx, reason);
  if (ctx.sessionsDir === undefined || ctx.containerIdPath === undefined) {
    ctx.log("RESUME OFF: no session/container metadata configured — herdr restores a plain shell");
    return;
  }
  if (!sessionPrefixHolds(ctx.sessionsDir, ctx.containerSessionDir)) {
    ctx.log(
      `RESUME DEGRADED: session prefix rewrite does not hold (host dir ${ctx.sessionsDir} vs container ${ctx.containerSessionDir}) — in-container restore disabled (spec §4.4)`,
    );
    return;
  }
  ctx.resumeEnabled = true;
  ctx.sessionTimer = setInterval(() => sessionPoll(ctx), ctx.sessionPollMs);
  ctx.sessionTimer.unref?.();
}

export function stopSessionLeg(ctx) {
  if (ctx.sessionTimer) {
    clearInterval(ctx.sessionTimer);
    ctx.sessionTimer = null;
  }
}
