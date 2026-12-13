import assert from "node:assert/strict";
import { unlandedParked } from "./afkparked-lib.mjs";

const why = (e) => {
  assert(e === null || e === undefined || typeof e === "string" || typeof e === "object", `why prints the failure ${JSON.stringify(e)} on a retry line, and the catch blocks hand it whatever threw — a throw of a string is as likely as an Error here`);
  const text = e?.message ?? e;
  assert(text === null || text === undefined || typeof text === "string", `why printed ${JSON.stringify(text)} as the reason the relabel failed, and a retry line whose reason is not text tells the operator nothing about what to redo`);
  return text;
};

const RETRY_NOTE = (ref, ticket) => {
  assert(typeof ref === "string" && ref.length > 0, `RETRY_NOTE names ${JSON.stringify(ref)} as the ref to land, and that command is the note's only repair — an empty ref leaves the operator nothing to land`);
  assert(Number.isInteger(ticket) && ticket > 0, `RETRY_NOTE prints land ${ticket} for a ticket of type ${typeof ticket}, and the parked basket records it as the number parsed out of the ref name`);
  return `Parked work exists at \`${ref}\`, so the AFK runner will not pick this ticket. Land it with \`node .sandcastle/afkparked.mjs land ${ticket}\`, or delete that ref to retry from scratch, then set \`ready-for-agent\` again. Relabeled \`ready-for-human\`. `;
};

export async function relabelParkedTickets({ gh, root, errOut }) {
  assert(typeof gh === "function", `relabelParkedTickets drives ${typeof gh} for the listing and for every relabel, and the startup relabel is handed the queue's injected gh`);
  assert(typeof errOut?.write === "function", `relabelParkedTickets reports a failed listing, relabel and note to ${typeof errOut?.write}, and each of its three catch blocks writes the retry promise there`);
  assert(typeof root === "string", `relabelParkedTickets reads the parked baskets out of ${JSON.stringify(root)}, and unlandedParked walks the refs in that directory`);
  const baskets = new Map(unlandedParked(root).flatMap((p) => [p.ticket, ...p.tickets].map((n) => [n, p])));
  if (baskets.size === 0) return;
  let open;
  try {
    open = JSON.parse(await gh(["issue", "list", "--state", "open", "--label", "ready-for-agent", "--limit", "100", "--json", "number,labels"]));
  } catch (e) {
    errOut.write(`AFK queue: listing ready-for-agent tickets for the parked relabel failed (${why(e)}) — it retries at the next startup.\n`);
    return;
  }
  for (const issue of open.filter((i) => baskets.has(i.number) && (i.labels ?? []).some((l) => (l.name ?? l) === "ready-for-agent"))) {
    try {
      await gh(["issue", "edit", String(issue.number), "--add-label", "ready-for-human", "--remove-label", "ready-for-agent"]);
    } catch (e) {
      errOut.write(`AFK queue: relabeling parked #${issue.number} failed (${why(e)}) — it retries at the next startup.\n`);
      continue;
    }
    try {
      await gh(["issue", "comment", String(issue.number), "--body", RETRY_NOTE(baskets.get(issue.number).ref, baskets.get(issue.number).ticket)]);
    } catch (e) {
      errOut.write(`AFK queue: the note on parked #${issue.number} failed (${why(e)}) — the relabel stands, and no later startup lists the ticket to repeat it.\n`);
    }
  }
}
