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

  const stop = () => ladderStop(S);
  armSignalPolicy({ ...LADDER_SIGNAL_POLICY, steps: [stop], onExit: stop });

  const timer = setInterval(() => {
    void ladderTick(S);
  }, S.pollMs);
  timer.unref?.();
  S.timer = timer;

  ladderArmStartup(S);

  return { tier: () => S.tier, engageFallback: () => ladderEngageFallback(S), stop };
}
