export const DEFAULT_QUIET_MS = 2 * 60 * 60 * 1000;

export function quietCard(live, quietMs) {
  const hours = Math.round((quietMs / 3600000) * 100) / 100;
  return {
    kind: "needs-you",
    reason: `run ${live.id} has been quiet for ${hours} hours`,
    status: 0,
    logTail: live.tail ?? "",
    nextStep: "Read the log tail, then nudge the run or cancel it.",
  };
}

export function watchQuiet(live, { now, quietMs, postCard, settleCard }) {
  if (live.done) return;
  const seen = live.activityCount ?? 0;
  if (live.quietSeenCount !== seen || live.quietSince === undefined) {
    live.quietSeenCount = seen;
    live.quietSince = now;
    if (live.quietRaised) settleCard?.(live.id, live.quietItem);
    live.quietRaised = false;
    live.quietItem = null;
    return;
  }
  if (live.quietRaised || now - live.quietSince < quietMs) return;
  const posted = postCard?.(live.id, quietCard(live, quietMs));
  live.quietRaised = true;
  live.quietItem = posted?.item ?? null;
}
