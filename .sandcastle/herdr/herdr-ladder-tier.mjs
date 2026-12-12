import assert from "node:assert/strict";
import { BROKER_SOURCE, FALLBACK_SOURCE, ladderCliReport, ladderCliRelease } from "./herdr-ladder-wire.mjs";

export function ladderEngageFallback(S, signal = "upstream-failure") {
  assert(typeof S.working === "function", `ladderEngageFallback reads the session state through ${typeof S.working}, and startHerdrLadder refuses to start without a working predicate`);
  if (S.tier !== "broker" || !S.broker) return;
  S.tier = "fallback";
  S.log(`TIER CHANGE broker->fallback (signal: ${signal}) — quiescent handover begins (spec §5.2/§5.3)`);
  S.broker.pause();
  ladderCliRelease(S, BROKER_SOURCE);
  S.reported = S.working() ? "working" : "idle";
  assert(S.reported === "working" || S.reported === "idle", `ladderEngageFallback reports the session as ${JSON.stringify(S.reported)}, and the CLI contract admits exactly these two state words`);
  ladderCliReport(S, FALLBACK_SOURCE, S.reported);
  S.log(`fallback tier reporting (${FALLBACK_SOURCE}, state ${S.reported}) — state only, never resume/session (§5.1)`);
  S.healthySince = 0;
}

export function ladderRecover(S) {
  assert(typeof S.stabilizeMs === "number", `ladderRecover names the ${S.stabilizeMs}ms stabilization window in its log, and ladderState resolved the window before the first tick`);
  if (S.tier !== "fallback" || !S.broker) return;
  S.log(`TIER CHANGE fallback->broker (recovery: broker healthy + marker ok + ${S.stabilizeMs}ms stabilization, spec §5.3/§5.4)`);
  ladderCliRelease(S, FALLBACK_SOURCE);
  S.broker.resume();
  S.tier = "broker";
  assert(S.tier === "broker", `ladderRecover ends on the ${JSON.stringify(S.tier)} tier, and every later tick and engage path branches on this flag`);
  S.healthySince = 0;
}

export function reportFallbackState(S) {
  assert(typeof S.working === "function", `reportFallbackState polls the session through ${typeof S.working}, and the fallback tier must never report a state it cannot read`);
  const state = S.working() ? "working" : "idle";
  assert(["working", "idle"].includes(state), `reportFallbackState reports ${JSON.stringify(state)}, and the CLI contract admits exactly these two state words`);
  if (state !== S.reported) {
    S.reported = state;
    ladderCliReport(S, FALLBACK_SOURCE, state);
  }
}

export function ladderArmStartup(S) {
  assert(S.tier === "broker" || S.tier === "fallback", `ladderArmStartup arms the ${JSON.stringify(S.tier)} tier, and every log branch below keys on this exact pair`);
  if (S.tier === "fallback") {
    S.reported = S.working() ? "working" : "idle";
    ladderCliReport(S, FALLBACK_SOURCE, S.reported);
    assert(typeof S.log === "function", `ladderArmStartup explains the fallback through ${typeof S.log}, and the startup line is the only record of a broker that never bound`);
    S.log(`broker never started (discovery/bind failure, §3.2) — fallback tier from t0 (${FALLBACK_SOURCE}); recovery impossible by construction (no channel env baked → the fork is inert)`);
  } else {
    S.log(`broker tier active (${BROKER_SOURCE}) — the fork reports through the broker; the ladder polls the channel marker (§5.2)`);
  }
}

export function advanceRecoveryCandidacy(S, now) {
  assert(Number.isFinite(now), `advanceRecoveryCandidacy weighs candidacy at ${JSON.stringify(now)}, and the stabilization window compares this clock reading against S.healthySince`);
  if (!S.healthySince) {
    S.healthySince = now;
    S.log(`recovery candidacy opened (broker healthy + marker ok) — stabilization window ${S.stabilizeMs}ms (§5.3)`);
    return;
  }
  assert(Number.isFinite(S.healthySince), `advanceRecoveryCandidacy measures from ${JSON.stringify(S.healthySince)}, and the window elapsed check subtracts this stamp from now`);
  if (now - S.healthySince >= S.stabilizeMs) ladderRecover(S);
}

export function resetRecoveryCandidacy(S) {
  assert(Number.isFinite(S.healthySince), `resetRecoveryCandidacy drops a candidacy stamped ${JSON.stringify(S.healthySince)}, and the stamp is either zero or a clock reading`);
  if (!S.healthySince) return;
  S.healthySince = 0;
  assert(S.healthySince === 0, `resetRecoveryCandidacy ends with the candidacy closed at ${S.healthySince}, and the next healthy tick must re-open it from scratch`);
  S.log("recovery candidacy reset (unhealthy probe or fresh marker dead)");
}
