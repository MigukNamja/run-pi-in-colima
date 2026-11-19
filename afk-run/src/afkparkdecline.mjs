import { refusalBlame } from "./afkblame.mjs";
import { parkable, repairBudgetSpent, strandTickets } from "./afkparked.mjs";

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

export function parkDeclineStop({ turn, state, summary, decline, failures }) {
  summary.failed++;
  state.repairFailures = Math.max(state.repairFailures, failures);
  const stopReason = declineStopReason(decline);
  turn.errOut.write(`AFK queue: ${stopReason}.\n`);
  return { next: "stop", stopReason, exitCode: 1 };
}

export function startupDecline({ root, state, refusal }) {
  if (!state.strand || !repairBudgetSpent(state.carriedFailures)) return null;
  const { ticket, startTip } = state.strand;
  const kind = refusal.kind ?? "unknown";
  const foreign = strandTickets(root, startTip).tickets.filter((n) => n !== ticket);
  if (foreign.length > 0) return { ticket, kind, reason: `the strand also carries ${foreign.map((n) => `#${n}`).join(", ")}` };
  const { verdict } = refusalBlame({ root, startTip, refusal });
  return parkable({ verdict, kind, budgetSpent: true }) ? null : { ticket, kind, reason: declineReasonFor({ verdict, kind }) };
}
