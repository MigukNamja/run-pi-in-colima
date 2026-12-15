import assert from "node:assert/strict";
import net from "node:net";
import { BROKER_SOURCE, FALLBACK_SOURCE, PROBE_TIMEOUT_MS, ladderCliRelease, ladderReadMarker } from "./herdr-ladder-wire.mjs";
import { advanceRecoveryCandidacy, ladderEngageFallback, reportFallbackState, resetRecoveryCandidacy } from "./herdr-ladder-tier.mjs";

export function ladderProbeUpstream(socketPath) {
  assert(socketPath === undefined || typeof socketPath === "string", `ladderProbeUpstream dials ${typeof socketPath}, and the recovery rungs hand it the broker socket path string`);
  if (!socketPath) return Promise.resolve(false);
  assert(PROBE_TIMEOUT_MS > 0, `ladderProbeUpstream abandons the probe after ${PROBE_TIMEOUT_MS}ms, and a non-positive timeout would settle the rung before the connect event lands`);
  return new Promise((res) => {
    let done = false;
    const finish = (ok) => {
      assert(typeof ok === "boolean", `finish settles the probe with ${typeof ok}, and the recovery rung reads a strict boolean from this promise`);
      assert(typeof res === "function", `finish answers the probe promise through ${typeof res}, and ladderAdvanceRecovery awaits exactly this promise`);
      if (done) return;
      done = true;
      clearTimeout(guard);
      s.destroy();
      res(ok);
    };
    const guard = setTimeout(() => finish(false), PROBE_TIMEOUT_MS);
    guard.unref?.();
    const s = net.createConnection(socketPath);
    s.on("connect", () => finish(true));
    s.on("error", () => finish(false));
  });
}

export function ladderApplyMarker(S) {
  assert(typeof S.markerPath === "string", `ladderApplyMarker reads the marker at ${JSON.stringify(S.markerPath)}, and ladderState resolved the path before the first tick`);
  const m = ladderReadMarker(S.markerPath);
  assert(m === null || typeof m === "string", `ladderApplyMarker read ${JSON.stringify(m)}, and the marker file carries either a line or nothing`);
  if (m === null || m === S.lastMarker) return;
  S.lastMarker = m;
  const state = m.split(/\s+/)[0];
  assert(typeof state === "string", `ladderApplyMarker branched on ${JSON.stringify(state)}, and only the dead and ok words move the marker state`);
  if (state === "dead") {
    S.markerDead = true;
    S.log("channel marker dead observed (fresh write this run) — the fork's second consecutive failed dial (§5.2 signal 2)");
    ladderEngageFallback(S, "channel-marker");
  } else if (state === "ok") {
    S.markerDead = false;
    S.log("channel marker ok observed (fresh write this run) — the fork's first successful redial (§5.4)");
  }
}

const RECOVERY_RUNGS = [
  (_S, listenerUp) => listenerUp,
  (S) => !S.markerDead,
  (S) => ladderProbeUpstream(S.socketPath),
];

async function brokerHealthy(S, listenerUp) {
  assert(typeof listenerUp === "boolean", `brokerHealthy weighs the listener as ${listenerUp}, and ladderTick reports isListening or the rebind outcome — a strict boolean`);
  assert(RECOVERY_RUNGS.length === 3, `brokerHealthy walks ${RECOVERY_RUNGS.length} rungs, and a dropped rung would silently skip one of the three health checks the spec names`);
  for (const rung of RECOVERY_RUNGS) {
    if (!(await rung(S, listenerUp))) return false;
  }
  return true;
}

async function ladderAdvanceRecovery(S, listenerUp) {
  assert(typeof S.stabilizeMs === "number", `ladderAdvanceRecovery weighs recovery against ${S.stabilizeMs}ms, and advanceRecoveryCandidacy compares the candidacy age to this window`);
  reportFallbackState(S);
  if (!S.broker) return;
  const healthy = await brokerHealthy(S, listenerUp);
  assert(typeof healthy === "boolean", `ladderAdvanceRecovery weighed the broker as ${healthy}, and only a strict true opens the recovery candidacy`);
  const now = Date.now();
  if (healthy) advanceRecoveryCandidacy(S, now);
  else resetRecoveryCandidacy(S);
}

export async function ladderTick(S) {
  assert(typeof S.stopped === "boolean", `ladderTick runs while stopped=${S.stopped}, and ladderStop flips the flag so a late timer cannot report after the release`);
  if (S.stopped || S.ticking) return;
  S.ticking = true;
  assert(typeof S.ticking === "boolean", `ladderTick holds the re-entry guard at ${S.ticking}, and the next tick skips while a probe is still in flight`);
  try {
    ladderApplyMarker(S);
    let listenerUp = false;
    if (S.broker) {
      listenerUp = S.broker.isListening() ? true : await S.broker.rebind();
    }
    if (S.tier === "broker") {
      return;
    }
    await ladderAdvanceRecovery(S, listenerUp);
  } catch (e) {
    S.log(`ladder tick FAILED (${e?.message ?? e}) — the next tick re-reads the marker and re-probes`);
  } finally {
    S.ticking = false;
  }
}

export function ladderStop(S) {
  assert(typeof S.timer === "object" || S.timer === null, `ladderStop clears the ${typeof S.timer} timer slot, and startHerdrLadder assigns the interval before it arms the signals`);
  assert(BROKER_SOURCE !== FALLBACK_SOURCE, `ladderStop releases ${JSON.stringify(BROKER_SOURCE)} and ${JSON.stringify(FALLBACK_SOURCE)}, and identical sources would let one release answer for the other`);
  if (S.stopped) return;
  S.stopped = true;
  clearInterval(S.timer);
  ladderCliRelease(S, BROKER_SOURCE);
  ladderCliRelease(S, FALLBACK_SOURCE);
  S.log("ladder stopped — both sources released (spec §5.5)");
}
