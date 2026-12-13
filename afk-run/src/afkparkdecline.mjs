import assert from "node:assert/strict";
import { REPAIR_BUDGET } from "./afkparked-lib.mjs";

const short = (tip) => {
  assert(tip === null || tip === undefined || typeof tip === "string" || typeof tip === "number", `short prints the strand's start tip ${JSON.stringify(tip)} in the decline line's "start tip" field, and a tip that is neither a sha nor a number prints as [object Object]`);
  const shown = tip ? String(tip).slice(0, 7) : "none";
  assert(shown === "none" || shown.length <= 7, `short printed ${JSON.stringify(shown)} as the start tip, and anything wider than the seven characters the line reserves for a sha runs the sentence's next field into it`);
  return shown;
};

export function declineReasonFor({ verdict, kind }) {
  assert(typeof verdict === "string" && verdict.length > 0, `declineReasonFor prints blame verdict ${JSON.stringify(verdict)}, and the declined-park line names the verdict the park was refused by — an empty one reads as a blank blame`);
  assert(typeof kind === "string" && kind.length > 0, `declineReasonFor prints a ${JSON.stringify(kind)} refusal, and the kind is the refusal that spent the repair budget`);
  return verdict === "own" ? `a ${kind} refusal is not a kind that parks` : `blame verdict ${verdict}`;
}

export function declineLine({ ticket, kind, blame, startTip, declined }) {
  assert(Array.isArray(blame?.named), `declineLine counts ${typeof blame?.named} refusal-named paths, and the line prints blame.named.length — a non-array means the blame verdict arrived without the paths it was judged on`);
  assert(declined !== null && typeof declined === "object", `declineLine records the reason on ${JSON.stringify(declined)}, and its caller reads declined.reason back to decide whether the park was declined`);
  declined.reason = declineReasonFor({ verdict: blame.verdict, kind });
  return `AFK queue: #${ticket} not parked — repair budget spent, ${kind} refusal, blame ${blame.verdict}, ${blame.named.length} refusal-named path(s), ${blame.sessionCount} path(s) in the session diff, start tip ${short(startTip)}.\n`;
}

export function declineStopReason({ ticket, kind, reason }) {
  assert(typeof kind === "string" && kind.length > 0, `declineStopReason refuses the night on a ${JSON.stringify(kind)} sync refusal, and the stop reason names the kind the operator has to look at`);
  assert(typeof reason === "string" && reason.length > 0, `declineStopReason prints the park decline as ${JSON.stringify(reason)}, and a blank reason stops the night without saying why the strand is still there`);
  return `sync refused (${kind}) — #${ticket}'s repair budget is spent and parking declined (${reason}); the night stops here with the strand left on afk/staging, nothing rewritten`;
}

export function parkDeclineStop({ turn, state, summary, decline }) {
  assert(typeof turn?.errOut?.write === "function", `parkDeclineStop reports the stop to ${typeof turn?.errOut?.write}, and the night's last line goes through that sink before the queue exits 1`);
  assert(Number.isInteger(state?.repairFailures) && Number.isInteger(summary?.failed), `parkDeclineStop raises repairFailures from ${JSON.stringify(state?.repairFailures)} and counts ${JSON.stringify(summary?.failed)} failures, and both are incremented — a non-number would carry NaN through the rest of the night's report`);
  summary.failed++;
  state.repairFailures = Math.max(state.repairFailures, REPAIR_BUDGET);
  const stopReason = declineStopReason(decline);
  turn.errOut.write(`AFK queue: ${stopReason}.\n`);
  return { next: "stop", stopReason, exitCode: 1 };
}
