import { statusOf } from "./supervisor-child.mjs";

export const DEFAULT_BUDGET_MS = 60 * 60 * 1000;
const HUMAN_WAIT = "waiting";

export function budgetFromEnv(env = process.env) {
  const minutes = Number(env.VITO_RUN_BUDGET_MINUTES);
  return Number.isFinite(minutes) && minutes > 0 ? minutes * 60 * 1000 : DEFAULT_BUDGET_MS;
}

export function budgetCard(live, budgetMs) {
  const minutes = Math.round((budgetMs / 60000) * 100) / 100;
  return {
    kind: "needs-you",
    reason: `run ${live.id} was stopped after its ${minutes}-minute time budget`,
    status: 408,
    logTail: live.tail ?? "",
    nextStep: "Read the log tail, then retry the run with a narrower task or raise VITO_RUN_BUDGET_MINUTES.",
  };
}

export function accrueBudget(live, { runsDir, now, budgetMs, stop, postCard }) {
  const last = live.budgetTickAt ?? live.startedAt ?? now;
  live.budgetTickAt = now;
  if (live.done || live.cancelRequested) return;
  if (statusOf(runsDir, live.id) === HUMAN_WAIT) return;
  live.activeMs = (live.activeMs ?? 0) + (now - last);
  if (live.activeMs < budgetMs) return;
  postCard?.(live.id, budgetCard(live, budgetMs));
  stop(live);
}
