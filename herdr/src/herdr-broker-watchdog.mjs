import { classifyInspectOutcome } from "./herdr-broker-inspect.mjs";
import { readContainerId } from "./herdr-broker-session-meta.mjs";

function replaced(ctx, filed) {
  if (!ctx.watchdogCapturedId || !filed || filed === ctx.watchdogCapturedId) return false;
  if (!ctx.watchdogConfirmed) {
    ctx.watchdogCapturedId = filed;
    ctx.watchdogStrikes = 0;
    return false;
  }
  ctx.watchdogDone = true;
  ctx.log(
    `broker STOPPED: sandbox container ${ctx.watchdogCapturedId} confirmed replaced — the sandbox id file now names ${filed} (an old container id never comes back)`,
  );
  ctx.stop();
  return true;
}

function applyVerdict(ctx, outcome) {
  const verdict = classifyInspectOutcome(outcome);
  if (verdict === "exists") {
    ctx.watchdogConfirmed = true;
    ctx.watchdogStrikes = 0;
    return;
  }
  if (verdict === "removed") {
    ctx.watchdogStrikes += 1;
    if (ctx.watchdogStrikes >= 2) {
      ctx.watchdogDone = true;
      ctx.log(
        `broker STOPPED: sandbox container ${ctx.watchdogCapturedId} confirmed removed — docker inspect returned No such object twice consecutively (one interval apart)`,
      );
      ctx.stop();
    }
    return;
  }
  ctx.watchdogStrikes = 0;
}

async function watchdogTick(ctx) {
  if (ctx.watchdogDone || ctx.watchdogProbeInFlight || ctx.watchdogTimer === null) return;
  const filed = readContainerId(ctx);
  if (replaced(ctx, filed)) return;
  if (!ctx.watchdogCapturedId) {
    if (!filed) return;
    ctx.watchdogCapturedId = filed;
    ctx.watchdogStrikes = 0;
  }
  ctx.watchdogProbeInFlight = true;
  let outcome;
  try {
    outcome = await ctx.inspectProbe(ctx.watchdogCapturedId);
  } catch {
    outcome = { code: null, stderr: "", timedOut: false };
  }
  ctx.watchdogProbeInFlight = false;
  if (ctx.watchdogTimer === null) return;
  applyVerdict(ctx, outcome);
}

export function startWatchdog(ctx) {
  ctx.watchdogTick = () => watchdogTick(ctx);
}

export function armWatchdog(ctx) {
  if (!(ctx.containerRemovalPollMs > 0 && ctx.containerIdPath !== undefined)) {
    if (ctx.containerIdPath === undefined) {
      ctx.log("WATCHDOG OFF: no container id path configured — the container-removal watchdog is disarmed");
    }
    return;
  }
  ctx.watchdogTimer = setInterval(() => {
    void ctx.watchdogTick();
  }, ctx.containerRemovalPollMs);
  ctx.watchdogTimer.unref?.();
}

export function stopWatchdog(ctx) {
  if (ctx.watchdogTimer) {
    clearInterval(ctx.watchdogTimer);
    ctx.watchdogTimer = null;
  }
}
