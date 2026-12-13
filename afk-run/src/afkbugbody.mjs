import assert from "node:assert/strict";
import { gitStatus } from "./afkgit.mjs";
import { mergeBlockedLabel, STAGING_BRANCH } from "./afksync.mjs";
import { watchdogBlockedLine } from "./watchdogcapture.mjs";

export const MERGE_BLOCKED_TAG = "afk:merge-blocked";
export const MERGE_BLOCKED_TITLE = "AFK cannot merge afk/staging to main";

const isMergeBlockedBug = (issue) => typeof issue?.body === "string" && issue.body.includes(MERGE_BLOCKED_TAG);

export function mergeBlockedTips(body) {
  return [...String(body ?? "").matchAll(new RegExp(`${MERGE_BLOCKED_TAG} tip=([0-9a-f]{40})`, "g"))].map((m) => m[1]);
}

export function mergeBlockedRefs(body) {
  const refs = [];
  for (const m of String(body ?? "").matchAll(/^refs: ((?:#\d+)(?:, #\d+)*)$/gm)) {
    for (const r of m[1].matchAll(/#(\d+)/g)) {
      const n = Number(r[1]);
      if (!refs.includes(n)) refs.push(n);
    }
  }
  return refs;
}

export function mergeBlockedFailures(body) {
  const all = [...String(body ?? "").matchAll(/repair attempts failed: (\d+)/g)].map((m) => Number(m[1]));
  return all.length ? all[all.length - 1] : 0;
}

export async function findOpenMergeBlockedBugs(gh) {
  assert(typeof gh === "function", `findOpenMergeBlockedBugs asks the tracker through ${typeof gh} for the open merge-blocked bugs, and the sweep and both filing paths read this list to decide whether to file or update`);
  const raw = await gh(["issue", "list", "--state", "open", "--limit", "200", "--json", "number,body,labels"]);
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new Error(`gh issue list --state open --limit 200 --json number,body,labels exited 0 and answered ${parsed === null ? "null" : typeof parsed}, not a JSON array — the merge-blocked bug's dedupe key needs this read, so nothing is filed or swept on this pass; run that exact command by hand to see what it answers on this machine, then re-run`);
  const bugs = parsed.filter(isMergeBlockedBug);
  assert(bugs.every((bug) => Number.isInteger(bug?.number)), `findOpenMergeBlockedBugs sorts ${JSON.stringify(bugs.map((bug) => bug?.number))} as issue numbers, and a bug without one makes the comparator return NaN and the queue repair a bug it did not name`);
  return bugs.sort((a, b) => a.number - b.number);
}

export const isAgentActionable = (bug) => {
  assert(bug === null || bug === undefined || Array.isArray(bug.labels), `isAgentActionable reads ${JSON.stringify(bug?.labels)} as the label list of an open issue, and a non-array answers false for every bug so a repair session is never bought for one`);
  assert((bug?.labels ?? []).every((l) => l === null || l === undefined || typeof l === "object"), `isAgentActionable reads label ${JSON.stringify((bug?.labels ?? []).find((l) => l !== null && l !== undefined && typeof l !== "object"))} as a record, and the tracker answers a label with a name — a bare string never equals "ready-for-agent" and reads an actionable bug as abandoned`);
  return (bug?.labels ?? []).some((l) => l?.name === "ready-for-agent");
};

const PARKED_TAG = "afk:parked";
const isParkedBug = (bug) => String(bug?.body ?? "").includes(PARKED_TAG);

export function bugForStrand(bugs, tip, root, parked = false) {
  assert(Array.isArray(bugs), `bugForStrand looks through ${typeof bugs} for the bug carrying this strand, and the filing path hands it the open merge-blocked bugs the tracker answered — a non-array finds no bug and files a second one`);
  assert(typeof tip === "string", `bugForStrand asks git whether each recorded tip is an ancestor of ${JSON.stringify(tip)}, and a tip that is not a sha answers no ancestry, so the strand's own bug is missed`);
  const landed = (t) => gitStatus(["merge-base", "--is-ancestor", t, "HEAD"], root) === 0;
  const inStrand = (t) => !landed(t) && gitStatus(["merge-base", "--is-ancestor", t, tip], root) === 0;
  return bugs.find((bug) => mergeBlockedTips(bug.body).some(inStrand)) ?? (parked ? null : bugs.find((bug) => !isParkedBug(bug))) ?? null;
}

function mergeBlockedRepairStep(kind) {
  if (kind === "untraceable") {
    return (
      `2. A human lands this strand — the landing touches shell no boundary capture can measure, so no repair session can clear it: run \`bash bin/lib/afksync.sh --preflight\`, then merge \`${STAGING_BRANCH}\` into main yourself (a human's merge never meets the coverage gate), push, and delete \`${STAGING_BRANCH}\`.`
    );
  }
  if (kind === "shape") {
    return (
      `2. Fix the finding and commit to \`${STAGING_BRANCH}\`: the shape gate refuses an unchanged re-run, so \`bin/afk.sh\` alone would re-refuse — ` +
      `reduce the finding named in the captured output (repowise's lines carry the file:line), \`npm test\` green, commit; the next boundary re-runs the gate ` +
      `(\`VERIFY_BASE=$(git merge-base main ${STAGING_BRANCH}) VERIFY_HEAD=${STAGING_BRANCH} bash .github/scripts/verify-local.sh --only health --strict\`) and lands.`
    );
  }
  return (
    `2. Re-run \`bin/afk.sh\`: the boundary itself reconcile-merges a clean non-ff (gates: read-only merge-tree pre-check, the whole-tree gate — \`CI=true npm run verify -- --all --strict\` — under a hard bound, hooks active) — ` +
    `or, in a repair session, merge main INTO \`${STAGING_BRANCH}\` OR rebase \`${STAGING_BRANCH}\` onto main, the gate green either way; the boundary then lands.`
  );
}

function parkedLines(parked) {
  if (!parked) return [];
  return [
    `<!-- ${PARKED_TAG} ref=${parked.ref} ticket=${parked.ticket} kind=${parked.kind} start=${parked.startTip ?? "none"} tip=${parked.parkedTip} -->`,
    `PARKED (#710): ticket #${parked.ticket}'s own commits were unlandable (${parked.kind}); they moved off \`${STAGING_BRANCH}\` to \`${parked.ref}\` (start tip ${parked.startTip ?? "none"}, parked tip ${parked.parkedTip}) so every later ticket lands. Land them with \`node afk-run/src/afkparked.mjs land ${parked.ticket}\` — the boundary re-runs the merge-tree pre-check, whole-tree gate, shape and coverage against current main; never a bare \`git merge\`.`,
  ];
}

const parkedRepairStep = (parked) => `2. A dependent ticket editing a file this branch changed surfaces as a conflict at the landing and is reported here — resolve it on \`${parked.ref}\`, never auto-resolved.`;

export function mergeBlockedBody({ tip, count, kind, refs, detail, rejected, watchdog, repairFailures, update, parked = null }) {
  assert(typeof tip === "string" && tip.length > 0, `mergeBlockedBody files the stranded commits under the tip ${JSON.stringify(tip)}, and the body's dedupe marker records that sha — a blank one files a bug about no commit`);
  assert(Array.isArray(refs), `mergeBlockedBody prints ${typeof refs} ticket refs as the repair trail, and it reads refs.length on the first line of the body, so a non-array writes no guide at all`);
  const tail = String(detail ?? "").trim();
  return [
    `<!-- ${MERGE_BLOCKED_TAG} tip=${tip} -->`,
    ...parkedLines(parked),
    "The end-of-run sync could not land the run's commits — they are stranded on `afk/staging` and nothing reached main (the landing rule: work that never reached main has not happened). This bug is the tracked, queued artifact of that refusal (#267 directive 3): the next invocation picks the repair up from here.",
    "",
    `- stranded tip: ${tip.slice(0, 7)} (${count} commit${count === 1 ? "" : "s"})`,
    update ? `- stranded at: ${new Date().toISOString()}` : null,
    `- classified reason: ${kind} — labeled ${mergeBlockedLabel(kind)} (${kind === "preflight" ? "environmental: the shared preflight refused — its named repair is the real blocker" : "see the reason below"})`,
    rejected ? `- trigger: ${String(rejected).trim()}` : null,
    watchdogBlockedLine(watchdog),
    `- ticket refs (from the \`#<n>:\` commit subjects): ${refs.length ? refs.map((n) => `#${n}`).join(", ") : "none attributed"}`,
    `- repair attempts failed: ${repairFailures}`,
    "",
    "Captured refusal output (tail):",
    ...tail.split("\n").map((l) => `    ${l}`),
    "",
    "Refusal record: `.sandcastle/last-sync-refused` (machine-local — a cache; THIS bug is the dedupe key).",
    "",
    "Repair (the launcher's own path only):",
    "1. `bash bin/lib/afksync.sh --preflight` — fix only what it names; its refusal is the floor.",
    parked ? parkedRepairStep(parked) : mergeBlockedRepairStep(kind),
    `Never: hand-merge \`${STAGING_BRANCH}\` host-side without the preflight, reset or stash the host tree, bypass hooks (\`--no-verify\`), force-push, or rewrite main's landed history.`,
    "Acceptance: staging merged or repaired-and-landed — every recorded tip an ancestor of the host branch (or patch-equivalent after a rebase repair), staging deleted, this bug closed with the landing sha.",
  ]
    .filter((l) => l != null)
    .join("\n");
}

export function mergeBlockedComment({ tip, count, kind, status }) {
  assert(typeof tip === "string" && tip.length > 0, `mergeBlockedComment posts an update against the stranded tip ${JSON.stringify(tip)}, and the comment names the short sha an operator matches against the strand`);
  assert(Number.isInteger(count), `mergeBlockedComment counts ${JSON.stringify(count)} stranded commits, and a non-number writes NaN commits into the line a human reads to judge the strand`);
  return [
    `The strand persists (tip ${tip.slice(0, 7)}, ${count} commit${count === 1 ? "" : "s"}; classified reason: ${kind}) — this bug is ${status === "filed" ? "filed" : "updated"} by the launcher's exit hook (#267).`,
    `Repair: \`bash bin/lib/afksync.sh --preflight\` first, then re-run \`bin/afk.sh\` (the boundary reconcile-merges a clean non-ff) or work a repair session (merge main INTO \`${STAGING_BRANCH}\`, or rebase \`${STAGING_BRANCH}\` onto main — suite green either way). Never reset/stash the host tree, never \`--no-verify\`, never force-push.`,
  ].join("\n");
}
