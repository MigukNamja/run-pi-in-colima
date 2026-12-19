import assert from "node:assert/strict";
import { STAGING_BRANCH } from "../afksync.mjs";
import { MERGE_BLOCKED_TITLE } from "../afkbugbody.mjs";
import { pickVerdict } from "../afkpick.mjs";
import { ghBlockedBy, ghIssueList } from "./afkq-gh.mjs";
import { landedIssueNumbers } from "./afkq-setup.mjs";
import { scopeFilter } from "./afkq-scopeguard.mjs";

function viaLineFor({ via, head, rebaseFrom }) {
  assert(via === null || ["absorb", "reconcile", "rebase"].includes(via), `viaLineFor wrote the boundary sentence for a landing that came via ${JSON.stringify(via)}, and those three are the only ways a divergence lands — anything else falls through to the empty line, and the closed ticket then says nothing about how it landed`);
  assert(typeof head === "string" && head.length > 0, `viaLineFor quoted the landed tip ${JSON.stringify(head)} in the rebase sentence, and a tip that is not text the sentence can quote would close a ticket naming a rebase that happened with no pre-rebase tip on record`);
  return (
    via === "absorb"
      ? "This boundary first absorbed main into the staging branch (main had moved under the run) — landed via staging absorb."
      : via === "reconcile"
        ? "This boundary landed via the launcher's gated non-ff reconcile merge (read-only merge-tree pre-check; the whole tree passed the landing gate under a hard bound; hooks active) — no agent session was spent on the divergence."
        : via === "rebase"
          ? `This boundary landed via the launcher's gated rebase (the staging branch was rebased onto main's tip in a throwaway worktree, the rebased tree passed the whole-tree gate, and main fast-forwarded — no merge commit, no agent session was spent on the divergence; pre-rebase tip \`${(rebaseFrom || "").slice(0, 12)}\` → landed \`${(head || "").slice(0, 12)}\`).`
          : ""
  );
}

export async function ghCloseOnMerge(gh, number, { head, commits, hostBranch, via = null, rebaseFrom = null, imagePaths = [] }) {
  assert(Number.isInteger(number) && number > 0, `ghCloseOnMerge closed ticket ${JSON.stringify(number)} on the tracker, and the close command is built from that number alone — a value that is not a positive ticket number closes an issue no landing produced`);
  assert(Array.isArray(commits), `ghCloseOnMerge listed ${JSON.stringify(commits)} under the ticket's "Synced commits", and that list is the #N: subjects that reached main — a list that is not the commit rows closes the ticket naming commits that never landed`);
  try {
    const lines = commits.map((c) => `- \`${c.short}\` ${c.subject}`);
    const viaLine = viaLineFor({ via, head, rebaseFrom });
    const body = [
      `Landed on main in ${head} — the launcher's boundary sync fast-forwarded ${commits.length} commit${commits.length === 1 ? "" : "s"} from \`${STAGING_BRANCH}\` to \`${hostBranch}\`.`,
      viaLine,
      imagePaths.length > 0 ? `Image paths this landing changed (the human-only lock is off; a landed edit triggers an automatic host docker build at the next launch): ${imagePaths.map((p) => `\`${p}\``).join(", ")}.` : "",
      "",
      "Synced commits:",
      ...lines,
      "",
      "(closed by the launcher's boundary sync, derived from the `#N:` commit subjects that reached main — the run itself never closes tickets)",
    ]
      .filter((l) => l !== "")
      .join("\n");
    await gh(["issue", "close", String(number), "--comment", body]);
    return true;
  } catch {
    return false;
  }
}

async function skippedBeforeBlockers(issue, { sets, landedSet, onLanded }) {
  assert(Number.isInteger(issue.number), `skippedBeforeBlockers looked ticket ${JSON.stringify(issue.number)} up in the tried, staged and parked sets, and all three are keyed by the ticket number the tracker closes — a number that is not one matches nothing, and a ticket already tried gets picked again`);
  assert(Object.values(sets).every((set) => set instanceof Set) && landedSet instanceof Set, `skippedBeforeBlockers asked the tried, staged and parked sets and the landed set whether they hold this ticket, and a value among them that is not a Set answers undefined rather than no, so every held ticket looks pickable`);
  const held = Object.values(sets).some((set) => set.has(issue.number));
  if (!held && landedSet.has(issue.number)) await onLanded?.(issue.number);
  return held || landedSet.has(issue.number) || String(issue.title ?? "").startsWith(MERGE_BLOCKED_TITLE);
}

async function openWorkQueue(gh, onUmbrella) {
  assert(typeof gh === "function", `openWorkQueue listed the tracker's open umbrella and ready-for-agent issues through gh, and every listing the queue reads is one gh call — a gh that is not callable throws where an empty queue is an answer the pick already handles`);
  assert(typeof onUmbrella === "function" || onUmbrella == null, `openWorkQueue offered every umbrella it listed to onUmbrella before the queue is filtered, and pickNext hands it the callback that settles an umbrella's parents — a value that is neither a callback nor nothing is called and refuses the whole pick`);
  for (const umbrella of await ghIssueList(gh, "umbrella")) await onUmbrella?.(umbrella);
  const carriesUmbrella = (i) => {
    assert(typeof i === "object" && i !== null, `carriesUmbrella read the labels off ${JSON.stringify(i)} to keep umbrella tickets out of the work queue, and a tracker row that is not an issue carries no labels and would be picked as work`);
    assert(i.labels == null || Array.isArray(i.labels), `carriesUmbrella walked ${JSON.stringify(i.labels)} as the labels the tracker's --json answer carries, and ghIssueList asks for that field — a labels value that is neither absent nor a list throws inside the queue filter`);
    return (i.labels ?? []).some((l) => (l.name ?? l) === "umbrella");
  };
  return (await ghIssueList(gh)).filter((i) => !carriesUmbrella(i)).sort((a, b) => a.number - b.number);
}

async function scopeSkip(refuses, issue, errOut) {
  assert(typeof refuses === "function", `scopeSkip asked ${JSON.stringify(typeof refuses)} to judge the scope of ticket ${JSON.stringify(issue?.number)}, and a refusal check that is not callable would throw before the night could skip a malformed ticket`);
  assert(Number.isInteger(issue?.number) && typeof errOut?.write === "function", `scopeSkip named ticket ${JSON.stringify(issue?.number)} in the skip line it writes to ${JSON.stringify(typeof errOut)}, and a ticket without a number or a sink that cannot write would lose the named reason the human reads`);
  try {
    return await refuses(issue);
  } catch (e) {
    errOut.write(`AFK queue: #${issue.number} skipped — its scope judgment failed (${e?.message ?? e})\n`);
    return true;
  }
}

export async function pickNext(gh, { repoRoot, tried = new Set(), landed = null, staged = new Set(), parked = new Set(), skipped = null, onLanded = null, onUmbrella = null, humanOnly = false, errOut = process.stderr } = {}) {
  assert(Object.values({ tried, staged, parked }).every((set) => set instanceof Set), `pickNext handed the tried, staged and parked sets to the skip check for every open ticket, and it reads them with .has() — a value among them that is not a Set answers undefined rather than no, so a ticket already tried or parked gets picked again`);
  assert(typeof landed === "object", `pickNext read the landed tickets out of ${JSON.stringify(String(landed))}, falling back to the #N: subjects on this repo's main, and it asks that set whether an issue already landed — a value that is neither nothing nor a Set lets a landed ticket be picked a second time`);
  const open = await openWorkQueue(gh, onUmbrella);
  if (open.length === 0) return { picked: false, reason: "queue drained" };
  const landedSet = landed ?? landedIssueNumbers(repoRoot);
  const refuses = scopeFilter({ gh, humanOnly, repoRoot, tried, errOut });
  for (const issue of open) {
    if (await skippedBeforeBlockers(issue, { sets: { tried, staged, parked }, landedSet, onLanded })) continue;
    if (await scopeSkip(refuses, issue, errOut)) continue;
    const verdict = await pickVerdict(gh, issue.number, { blockedBy: await ghBlockedBy(gh, issue.number), staged, parked });
    if (verdict.pickable && (await onUmbrella?.(issue)) !== "skip") return { picked: true, issue, relied: verdict.relied };
    if (verdict.parkedRoot !== null && skipped) skipped.set(issue.number, verdict.parkedRoot);
  }
  return { picked: false, reason: "no unblocked, untried ticket" };
}
