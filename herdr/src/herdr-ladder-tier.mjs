import { BROKER_SOURCE, FALLBACK_SOURCE, ladderCliReport, ladderCliRelease } from "./herdr-ladder-wire.mjs";

export function ladderEngageFallback(S, signal = "upstream-failure") {
  if (S.tier !== "broker" || !S.broker) return;
  S.tier = "fallback";
  S.log(`TIER CHANGE broker->fallback (signal: ${signal}) — quiescent handover begins (spec §5.2/§5.3)`);
  S.broker.pause();
  ladderCliRelease(S, BROKER_SOURCE);
  S.reported = S.working() ? "working" : "idle";
  ladderCliReport(S, FALLBACK_SOURCE, S.reported);
  S.log(`fallback tier reporting (${FALLBACK_SOURCE}, state ${S.reported}) — state only, never resume/session (§5.1)`);
  S.healthySince = 0;
}

export function ladderRecover(S) {
  if (S.tier !== "fallback" || !S.broker) return;
  S.log(`TIER CHANGE fallback->broker (recovery: broker healthy + marker ok + ${S.stabilizeMs}ms stabilization, spec §5.3/§5.4)`);
  ladderCliRelease(S, FALLBACK_SOURCE);
  S.broker.resume();
  S.tier = "broker";
  S.healthySince = 0;
}

export function reportFallbackState(S) {
  const state = S.working() ? "working" : "idle";
  if (state !== S.reported) {
    S.reported = state;
    ladderCliReport(S, FALLBACK_SOURCE, state);
  }
}

export function ladderArmStartup(S) {
  if (S.tier === "fallback") {
    S.reported = S.working() ? "working" : "idle";
    ladderCliReport(S, FALLBACK_SOURCE, S.reported);
    S.log(`broker never started (discovery/bind failure, §3.2) — fallback tier from t0 (${FALLBACK_SOURCE}); recovery impossible by construction (no channel env baked → the fork is inert)`);
  } else {
    S.log(`broker tier active (${BROKER_SOURCE}) — the fork reports through the broker; the ladder polls the channel marker (§5.2)`);
  }
}

export function advanceRecoveryCandidacy(S, now) {
  if (!S.healthySince) {
    S.healthySince = now;
    S.log(`recovery candidacy opened (broker healthy + marker ok) — stabilization window ${S.stabilizeMs}ms (§5.3)`);
    return;
  }
  if (now - S.healthySince >= S.stabilizeMs) ladderRecover(S);
}

export function resetRecoveryCandidacy(S) {
  if (!S.healthySince) return;
  S.healthySince = 0;
  S.log("recovery candidacy reset (unhealthy probe or fresh marker dead)");
}
