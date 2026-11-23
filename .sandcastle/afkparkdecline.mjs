import { REPAIR_BUDGET } from "./afkparked-lib.mjs";

const short = (tip) => (tip ? String(tip).slice(0, 7) : "none");

export function declineReasonFor({ verdict, kind }) {
  return verdict === "own" ? `a ${kind} refusal is not a kind that parks` : `blame verdict ${verdict}`;
}

export function declineLine({ ticket, kind, blame, startTip, declined }) {
  declined.reason = declineReasonFor({ verdict: blame.verdict, kind });
  return `AFK queue: #${ticket} not parked — repair budget spent, ${kind} refusal, blame ${blame.verdict}, ${blame.named.length} refusal-named path(s), ${blame.sessionCount} path(s) in the session diff, start tip ${short(startTip)}.\n`;
}

export function declineStopReason({ ticket, kind, reason }) {
  return `sync refused (${kind}) — #${ticket}'s repair budget is spent and parking declined (${reason}); the night stops here with the strand left on afk/staging, nothing rewritten`;
}

export function parkDeclineStop({ turn, state, summary, decline }) {
  summary.failed++;
  state.repairFailures = Math.max(state.repairFailures, REPAIR_BUDGET);
  const stopReason = declineStopReason(decline);
  turn.errOut.write(`AFK queue: ${stopReason}.\n`);
  return { next: "stop", stopReason, exitCode: 1 };
}
