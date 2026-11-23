import { STAGING_BRANCH } from "../afksync.mjs";
import { MERGE_BLOCKED_TITLE } from "../afkbugbody.mjs";
import { pickVerdict } from "../afkpick.mjs";
import { ghBlockedBy, ghIssueList } from "./afkq-gh.mjs";
import { landedIssueNumbers } from "./afkq-setup.mjs";
import { scopeFilter } from "./afkq-scopeguard.mjs";

function viaLineFor({ via, head, rebaseFrom }) {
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
  try {
    await gh(["issue", "close", String(number), "--comment", body]);
    return true;
  } catch {
    return false;
  }
}

async function skippedBeforeBlockers(issue, { sets, landedSet, onLanded }) {
  const held = Object.values(sets).some((set) => set.has(issue.number));
  if (!held && landedSet.has(issue.number)) await onLanded?.(issue.number);
  return held || landedSet.has(issue.number) || String(issue.title ?? "").startsWith(MERGE_BLOCKED_TITLE);
}

async function openWorkQueue(gh, onUmbrella) {
  for (const umbrella of await ghIssueList(gh, "umbrella")) await onUmbrella?.(umbrella);
  const carriesUmbrella = (i) => (i.labels ?? []).some((l) => (l.name ?? l) === "umbrella");
  return (await ghIssueList(gh)).filter((i) => !carriesUmbrella(i)).sort((a, b) => a.number - b.number);
}

export async function pickNext(gh, { repoRoot, tried = new Set(), landed = null, staged = new Set(), parked = new Set(), skipped = null, onLanded = null, onUmbrella = null, humanOnly = false, errOut = process.stderr } = {}) {
  const open = await openWorkQueue(gh, onUmbrella);
  if (open.length === 0) return { picked: false, reason: "queue drained" };
  const landedSet = landed ?? landedIssueNumbers(repoRoot);
  const refuses = scopeFilter({ gh, humanOnly, repoRoot, tried, errOut });
  for (const issue of open) {
    if (await skippedBeforeBlockers(issue, { sets: { tried, staged, parked }, landedSet, onLanded })) continue;
    if (await refuses(issue)) continue;
    const verdict = await pickVerdict(gh, issue.number, { blockedBy: await ghBlockedBy(gh, issue.number), staged, parked });
    if (verdict.pickable && (await onUmbrella?.(issue)) !== "skip") return { picked: true, issue, relied: verdict.relied };
    if (verdict.parkedRoot !== null && skipped) skipped.set(issue.number, verdict.parkedRoot);
  }
  return { picked: false, reason: "no unblocked, untried ticket" };
}
