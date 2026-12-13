import assert from "node:assert/strict";
import { ladderState } from "./herdr-ladder-wire.mjs";
import { ladderArmStartup, ladderEngageFallback } from "./herdr-ladder-tier.mjs";
import { ladderStop, ladderTick } from "./herdr-ladder-channel.mjs";
import { armSignalPolicy } from "./herdr-signalpolicy.mjs";

export { BROKER_SOURCE, FALLBACK_SOURCE, DEFAULT_POLL_MS, DEFAULT_STABILIZE_MS } from "./herdr-ladder-wire.mjs";
export { defaultMarkerPath } from "./herdr-ladder-wire.mjs";

export const LADDER_SIGNAL_POLICY = Object.freeze({
  signals: Object.freeze(["SIGINT", "SIGTERM"]),
  once: true,
  disarm: false,
  deferred: false,
  reraise: "none",
  exitCodes: Object.freeze({}),
});

export function startHerdrLadder(options) {
  if (!options?.paneId || typeof options.run !== "function" || typeof options.working !== "function") {
    throw new Error("startHerdrLadder: paneId, run and working are required");
  }

  const S = ladderState(options);
  assert(S.pollMs > 0, `the ladder polls every ${S.pollMs}ms, and a non-positive interval would spin the tick faster than the broker can answer`);

  const stop = () => {
    assert(typeof S.log === "function", `stop announces itself through ${typeof S.log}, and ladderStop logs the release line once both sources are released`);
    assert(S.timer === null || typeof S.timer === "object", `stop halts the ${typeof S.timer} timer the ladder armed, and ladderStop clears it so no tick survives the signal`);
    return ladderStop(S);
  };
  armSignalPolicy({ ...LADDER_SIGNAL_POLICY, steps: [stop], onExit: stop });

  const timer = setInterval(() => {
    void ladderTick(S);
  }, S.pollMs);
  timer.unref?.();
  S.timer = timer;
  assert(typeof S.timer === "object", `the ladder parked its ${typeof S.timer} timer on the state, and ladderTick guards re-entry through the same S`);

  ladderArmStartup(S);

  return { tier: () => S.tier, engageFallback: () => ladderEngageFallback(S), stop };
}
