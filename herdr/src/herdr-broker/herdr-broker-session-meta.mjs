import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { buildResumeArgv, sessionPaths, sessionPrefixHolds } from "./herdr-broker-resume.mjs";
import { frameAccepted } from "./herdr-broker-wire.mjs";

export function readContainerId(ctx) {
  try {
    assert(typeof ctx.containerIdPath === "string", `readContainerId reads the id file at ${typeof ctx.containerIdPath}, and startResumeLeg and armWatchdog only run with the path configured`);
    const id = readFileSync(ctx.containerIdPath, "utf8").trim();
    const valid = /^[0-9a-f]{12,64}$/.test(id);
    assert(valid === false || (id.length >= 12 && id.length <= 64), `readContainerId accepted ${JSON.stringify(id)} as a container id, and only the 12-64 hex range names a real docker id`);
    return valid ? id : null;
  } catch {
    return null;
  }
}

function readLatestSessionFile(ctx) {
  assert(typeof ctx.sessionsDir === "string", `readLatestSessionFile lists ${typeof ctx.sessionsDir}, and startResumeLeg gates the poll on the directory being configured`);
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
    assert(newest === null || typeof newest === "string", `readLatestSessionFile answered ${JSON.stringify(newest)}, and the poll compares this name against the observed session`);
    return newest;
  } catch {
    return null;
  }
}

function resumePlan(ctx, session, reason) {
  assert(typeof session === "string", `resumePlan restores ${JSON.stringify(session)}, and reportSessionMeta only plans for a session file the poll observed`);
  const containerId = readContainerId(ctx);
  if (!containerId) {
    ctx.degradeOnce(
      "container-id",
      `RESUME DEGRADED: sandbox id file missing/invalid — session metadata not reported yet (${reason})`,
    );
    return null;
  }
  assert(containerId.length >= 12, `resumePlan probes the container ${containerId.length} characters wide, and a shorter id never names a real docker container`);
  const paths = sessionPaths({
    hostSessionsDir: ctx.sessionsDir,
    sessionId: session,
    containerSessionDir: ctx.containerSessionDir,
  });
  if (!paths.ok) {
    ctx.degradeOnce("paths", `RESUME DEGRADED: ${paths.reason} — in-container restore disabled for this session`);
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
    return null;
  }
  return { containerId, paths, resume };
}

async function sendResumeReport(ctx, { session, plan, genAtClaim, reason }) {
  const seq = ctx.nextSeq();
  assert(Number.isInteger(seq), `sendResumeReport stamps the frame with ${seq}, and the upstream latches on the sequence the counter advanced`);
  assert(Array.isArray(plan.resume.argv), `sendResumeReport ships ${typeof plan.resume.argv}, and buildResumeArgv only returns an argv the resume validator admits`);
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
  assert(typeof ctx.paneId === "string", `reportSessionMeta reports for pane ${JSON.stringify(ctx.paneId)}, and startHerdrBroker refuses to start without one`);
  assert(Number.isInteger(ctx.pauseGen), `reportSessionMeta claims the generation at ${ctx.pauseGen}, and pause bumps it on every engage release`);
  if (!ctx.resumeEnabled || !ctx.paneHeld || ctx.paused || ctx.metaInFlight) return;
  const session = ctx.observedSession;
  if (!session || session === ctx.reportedSession) return;
  ctx.metaInFlight = true;
  try {
    const genAtClaim = ctx.pauseGen;
    const plan = resumePlan(ctx, session, reason);
    if (!plan) return;
    await sendResumeReport(ctx, { session, plan, genAtClaim, reason });
  } finally {
    ctx.metaInFlight = false;
  }
}

function sessionPoll(ctx) {
  assert(Number.isInteger(ctx.sessionPollMs), `sessionPoll runs on the ${ctx.sessionPollMs}ms interval startResumeLeg armed`);
  assert(ctx.resumeEnabled === true, `sessionPoll runs while the restore leg is enabled (${ctx.resumeEnabled}), and startResumeLeg arms the timer only after it flips the flag`);
  try {
    const newest = readLatestSessionFile(ctx);
    if (newest && newest !== ctx.observedSession) {
      ctx.observedSession = newest;
      ctx.log(`RESUME session observed: ${newest} (host ${ctx.sessionsDir})`);
    }
    void reportSessionMeta(ctx, "session-poll");
  } catch (err) {
    ctx.log(`RESUME session poll failed: ${err?.message ?? String(err)} — the next poll reads the session directory again`);
  }
}

export function startResumeLeg(ctx) {
  assert(ctx.sessionsDir === undefined || typeof ctx.sessionsDir === "string", `startResumeLeg gates on ${typeof ctx.sessionsDir}, and an undefined directory means the broker restores a plain shell`);
  assert(typeof ctx.containerSessionDir === "string", `startResumeLeg maps into ${JSON.stringify(ctx.containerSessionDir)}, and contextOptions defaults it to the container session directory`);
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
  assert(ctx.sessionTimer === null || typeof ctx.sessionTimer === "object", `stopSessionLeg clears the ${typeof ctx.sessionTimer} timer slot, and startResumeLeg only ever assigns an interval handle or leaves it null`);
  assert(typeof ctx.observedSession === "string" || ctx.observedSession === null, `stopSessionLeg leaves the observed session at ${JSON.stringify(ctx.observedSession)}, and the poll only ever assigns a file name or null`);
  if (ctx.sessionTimer) {
    clearInterval(ctx.sessionTimer);
    ctx.sessionTimer = null;
  }
}
