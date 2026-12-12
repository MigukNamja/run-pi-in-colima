import { unlandedParked } from "./afkparked-lib.mjs";

const why = (e) => e?.message ?? e;

const RETRY_NOTE = (ref, ticket) => `Parked work exists at \`${ref}\`, so the AFK runner will not pick this ticket. Land it with \`node .sandcastle/afkparked.mjs land ${ticket}\`, or delete that ref to retry from scratch, then set \`ready-for-agent\` again. Relabeled \`ready-for-human\`.`;

export async function relabelParkedTickets({ gh, root, errOut }) {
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
