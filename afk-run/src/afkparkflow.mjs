import { refusalBlame } from "./afkblame.mjs";
import { landParked, parkable, parkedBranches, parkStrand, reconcileParking } from "./afkparked.mjs";

async function announce({ gh, root, rec, file, errOut }) {
  const filed = await file({ gh, root, kind: rec.kind, detail: rec.detail, rejected: null, repairFailures: 0, errOut, parked: rec }).catch(() => null);
  try {
    await gh(["issue", "edit", String(rec.ticket), "--add-label", "ready-for-human", "--remove-label", "ready-for-agent"]);
  } catch (e) {
    errOut.write(`AFK queue: relabeling #${rec.ticket} ready-for-human failed — ${e?.message ?? e}; the parked ref keeps it out of the pick.\n`);
  }
  errOut.write(`AFK queue: #${rec.ticket}'s own commits are unlandable (${rec.kind}) — parked on ${rec.ref} (start ${String(rec.startTip).slice(0, 7)}, tip ${rec.parkedTip.slice(0, 7)}); ${filed?.number ? `bug #${filed.number} ${filed.status}` : "bug not filed"}; afk/staging is back at its pre-session tip.\n`);
}

export async function parkOwnStrand({ gh, root, ticket, sync, startTip, file, errOut }) {
  let rec = null;
  try {
    const blame = refusalBlame({ root, startTip, refusal: sync });
    if (!parkable({ verdict: blame.verdict, kind: sync.kind })) return null;
    const r = parkStrand({ root, ticket, kind: sync.kind, startTip, detail: sync.detail });
    if (!r.parked) errOut.write(`AFK queue: parking #${ticket} refused (${r.why}) — fail closed, the strand stays on afk/staging.\n`);
    rec = r.parked ? r : null;
  } catch (e) {
    errOut.write(`AFK queue: classifying the refusal for parking failed (${e?.message ?? e}) — fail closed, nothing moved.\n`);
  }
  if (rec) await announce({ gh, root, rec, file, errOut });
  return rec;
}

export async function reconcileParkedStartup({ gh, root, file, errOut }) {
  let rec = null;
  try {
    rec = reconcileParking(root);
  } catch (e) {
    errOut.write(`AFK queue: reconciling the parking journal failed (${e?.message ?? e}) — it retries at the next startup.\n`);
  }
  if (!rec) return;
  errOut.write(`AFK queue: the parking journal for #${rec.ticket} was ${rec.outcome} at startup.\n`);
  if (rec.outcome === "completed") await announce({ gh, root, rec: { ...rec, ref: rec.ref }, file, errOut });
}

export async function landParkedReporting({ gh, root, ticket, syncArgs, findBugs, bugFor }) {
  const tip = parkedBranches(root).find((p) => p.ticket === ticket)?.tip;
  const res = await landParked({ root, ticket, syncArgs });
  if (res.outcome !== "refused" || !tip) return res;
  const bug = bugFor(await findBugs(gh), tip, root, true);
  const body = `The parked landing of ${res.ref} was refused against current main (${res.kind}) — never auto-resolved; the branch is untouched:\n\n${String(res.detail ?? "").slice(-1500)}`;
  if (bug) await gh(["issue", "comment", String(bug.number), "--body", body]);
  return res;
}
