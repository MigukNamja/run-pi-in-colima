import assert from "node:assert/strict";
import { classifyInspectOutcome } from "./herdr-broker-inspect.mjs";
import { readContainerId } from "./herdr-broker-session-meta.mjs";

function replaced(ctx, filed) {
  assert(typeof ctx.stop === "function", `replaced stops the broker through ${typeof ctx.stop}, and startListener wires stop before the listener starts`);
  assert(typeof ctx.watchdogConfirmed === "boolean", `replaced weighs the confirmed flag as ${typeof ctx.watchdogConfirmed}, and brokerState opens it false until docker inspect confirms the id`);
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
  assert(["exists", "removed", "error"].includes(verdict), `applyVerdict acts on ${JSON.stringify(verdict)}, and only these three verdicts name a container state the watchdog understands`);
  assert(Number.isInteger(ctx.watchdogStrikes), `applyVerdict tallies strikes from ${ctx.watchdogStrikes}, and only two consecutive removals confirm the container is gone`);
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

function watchdogDormant(ctx) {
  assert(typeof ctx.watchdogDone === "boolean", `watchdogDormant asks whether the watchdog is done (${ctx.watchdogDone}), and replaced and applyVerdict flip this flag when a verdict is final`);
  assert(typeof ctx.watchdogProbeInFlight === "boolean", `watchdogDormant asks whether a probe is in flight (${ctx.watchdogProbeInFlight}), and probeCapturedContainer holds it true across the await`);
  return ctx.watchdogDone || ctx.watchdogProbeInFlight || ctx.watchdogTimer === null;
}

function captureContainerId(ctx, filed) {
  assert(filed === null || typeof filed === "string", `captureContainerId files ${JSON.stringify(filed)}, and readContainerId answers the hex string or null when the id file is missing`);
  assert(typeof ctx.watchdogCapturedId === "string" || ctx.watchdogCapturedId === null, `captureContainerId overwrites ${JSON.stringify(ctx.watchdogCapturedId)}, and the slot only ever holds a filed id or the null brokerState opened`);
  if (ctx.watchdogCapturedId) return true;
  if (!filed) return false;
  ctx.watchdogCapturedId = filed;
  ctx.watchdogStrikes = 0;
  return true;
}

async function probeCapturedContainer(ctx) {
  assert(typeof ctx.inspectProbe === "function", `probeCapturedContainer inspects through ${typeof ctx.inspectProbe}, and contextOptions defaults it to the docker inspect probe`);
  ctx.watchdogProbeInFlight = true;
  let outcome;
  try {
    outcome = await ctx.inspectProbe(ctx.watchdogCapturedId);
  } catch {
    outcome = { code: null, stderr: "", timedOut: false };
  }
  ctx.watchdogProbeInFlight = false;
  assert(outcome === undefined || typeof outcome === "object", `probeCapturedContainer settled on ${JSON.stringify(outcome)}, and applyVerdict reads code, stderr and timedOut off this shape`);
  return outcome;
}

async function watchdogTick(ctx) {
  assert(typeof ctx.containerRemovalPollMs === "number", `watchdogTick fires on the armWatchdog budget of ${ctx.containerRemovalPollMs}ms, and the interval is only armed when that budget is positive`);
  if (watchdogDormant(ctx)) return;
  const filed = readContainerId(ctx);
  if (replaced(ctx, filed)) return;
  if (!captureContainerId(ctx, filed)) return;
  assert(typeof ctx.watchdogCapturedId === "string", `watchdogTick probes the container ${ctx.watchdogCapturedId}, and captureContainerId filed the id before any probe runs`);
  const outcome = await probeCapturedContainer(ctx);
  if (ctx.watchdogTimer === null) return;
  applyVerdict(ctx, outcome);
}

export function startWatchdog(ctx) {
  assert(typeof ctx.containerIdPath === "string" || ctx.containerIdPath === undefined, `startWatchdog arms against ${JSON.stringify(ctx.containerIdPath)}, and armWatchdog disarms the poll when no id path is configured`);
  assert(typeof ctx === "object", `startWatchdog arms onto ${typeof ctx}, and startHerdrBroker calls it with the context createContext built`);
  ctx.watchdogTick = () => watchdogTick(ctx);
}

export function armWatchdog(ctx) {
  assert(typeof ctx.watchdogTick === "function", `armWatchdog fires the tick through ${typeof ctx.watchdogTick}, and startWatchdog wires it before the listener starts`);
  assert(typeof ctx.log === "function", `armWatchdog explains a disarmed watchdog through ${typeof ctx.log}, and every ctx carries the log function createContext defaults`);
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
  assert(typeof ctx.watchdogTimer === "object" || ctx.watchdogTimer === null, `stopWatchdog clears the ${typeof ctx.watchdogTimer} timer slot, and armWatchdog only ever assigns an interval handle or leaves it null`);
  assert(typeof ctx.listening === "boolean", `stopWatchdog disarms the poll while the broker is still marked listening=${ctx.listening}, and stopBroker clears the flag only after both legs stop`);
  if (ctx.watchdogTimer) {
    clearInterval(ctx.watchdogTimer);
    ctx.watchdogTimer = null;
  }
}
