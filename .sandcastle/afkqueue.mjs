
import { execFile, execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { candidateHostGatePrecheck, defaultDeepGate, defaultShapeGate, defaultSuiteGate, deepGateRequired, endOfRunSync, hostToolGap, mergeBlockedLabel, runBounded, runCandidateHostGate, STAGING_BRANCH, writeDeepRequired } from "./afksync.mjs";
import { forbiddenWorkWarning, noteRejectionSignature, recordRejection, refusalAttributionText, refusalBlame } from "./afkblame.mjs";
import { unlandedParked } from "./afkparked.mjs";
import { runEpilogue } from "./afkepilogue.mjs";
import { earlyRefusalOutcome, landParkedReporting, noteStrand, parkedOutcome, parkedReportLines, reconcileParkedStartup, seedStartupStrand } from "./afkparkflow.mjs";
import { attemptedCalls, blockedLine, captureTicketBases, humanOnlyDenialFor, newReviewLedger, parkUnreviewed, recordStreamEvent, reviewInvoked, streamObserved, unreviewedOutcome } from "./sessionrecord.mjs";
import { captureWatchdog, isWatchdogKill, postWatchdogNote, watchdogBlockedLine, watchdogReportSection, watchdogSandbox, streamWatch } from "./watchdogcapture.mjs";

const GH_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_TICKETS = 0;
const DEFAULT_MAX_MINUTES = 720;
const MS_PER_MINUTE = 60_000;
const DEFAULT_SESSION_RETRIES = 2;
const MAX_CONSECUTIVE_FAILURES = 3;
const MAX_CONSECUTIVE_REFUSALS = 3;
const DEFAULT_RETRY_BACKOFF_MS = 2000;
const SUBJECT_SCAN_LIMIT = 500;
const MERGE_BLOCKED_TAG = "afk:merge-blocked";
const OUTBOX_FILE = (number) => `${number}.md`;
const MERGE_BLOCKED_TITLE = "AFK cannot merge afk/staging to main";
const BASELINE_TARGET_SECS = 300;
const BASELINE_BOUND_FALLBACK_SECS = 600;
const BASELINE_RECORD = "host-baseline.json";
const BASELINE_OVERRUN_RECORD = "host-baseline-overruns.json";
const BASELINE_OVERRUN_TAG = "afk:baseline-overrun";
const BASELINE_OVERRUN_TITLE = "AFK host baseline exceeds its 5-minute target";
const BASELINE_STEP_HEADER = /^== ([a-z-]+)[ \t]*$/;
const BASELINE_VERDICT_LINE = /^[ \t]*(PASS|FAIL|SKIP)[ \t]+(\S+)(?:[ \t]+—[ \t]*(.*))?[ \t]*$/;
const BASELINE_CONTRACT_LINE = /^[ \t]*contract group:[ \t]*(PASS|FAIL)[ \t]+—/;
const CANNOT_RUN_LINE = /the step cannot run here:[ \t]*(install .*)$/;
const CONTAINER_CANARY_STEP = "canary";
const MAIN_RED_TAG = "afk:main-red";
const MAIN_RED_LABEL = "ready-for-agent";
const PROBE_RED_TAG = "afk:probe-red";
const PROBE_RED_LABEL = "ready-for-agent";
const PROBE_RECORD = "container-probe.json";
const PROBE_ARTIFACT = "probe.md";
const PROBE_WAIVER_FILE = "probe-waivers.json";
const PROBE_BOUND_FALLBACK_SECS = 1800;
const PROBE_BRANCH_PREFIX = "afk/probe-";
const PROBE_HOST_QUALIFIER = "@host-macos";
const PROBE_CONTAINER_QUALIFIER = "@container-linux";
const CANDIDATE_RECORD = "landing-candidate.json";
const CANDIDATE_ARTIFACT = "candidate.md";
const CANDIDATE_BRANCH_PREFIX = "afk/candidate-";
export const CANDIDATE_BUDGET_CAP = 3;

export const P3_WORST_CASE_RUNS = 1;
export const P4_WORST_CASE_RUNS = 2;

const NIGHT_REPORT = "night.md";
const SETUP_STATUS_FILE = "setup-status.txt";
const SETUP_TIMEOUT_MS = 300_000;

const sandboxSetupHooks = {
  sandbox: {
    onSandboxReady: [
      {
        command: "bash afk-run/src/sandbox-setup.sh || true",
        timeoutMs: SETUP_TIMEOUT_MS,
      },
    ],
  },
};

function clearSetupStatus(outboxDir) {
  rmSync(join(outboxDir, SETUP_STATUS_FILE), { force: true });
}

function setupStatusLine(outboxDir) {
  let raw = null;
  try {
    raw = readFileSync(join(outboxDir, SETUP_STATUS_FILE), "utf8");
  } catch {
    raw = null;
  }
  if (raw !== null) rmSync(join(outboxDir, SETUP_STATUS_FILE), { force: true });
  const line = raw === null ? "" : String(raw).split("\n", 1)[0].replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 200);
  return line ? `AFK setup: ${line}` : "AFK setup: status unavailable — the sandbox recorded no install outcome";
}


function gitOut(args, root) {
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}

export function landedIssueNumbers(root, limit = SUBJECT_SCAN_LIMIT) {
  const subjects = gitOut(["log", "--format=%s", `-n${limit}`, "HEAD"], root);
  if (!subjects) return new Set();
  const out = new Set();
  for (const m of subjects.matchAll(/^#(\d+):/gm)) out.add(Number(m[1]));
  return out;
}

function revListWithSubjects(root, from, to) {
  const out = gitOut(["log", "--reverse", "--format=%H %s", `${from}..${to}`], root);
  if (!out) return [];
  const commits = [];
  for (const line of out.split("\n")) {
    const m = line.match(/^([0-9a-f]{40}) (.*)$/);
    if (m) commits.push({ sha: m[1], short: m[1].slice(0, 7), subject: m[2] });
  }
  return commits;
}

function orderedIssueNumbers(commits) {
  const out = [];
  const seen = new Set();
  for (const { subject } of commits) {
    const m = subject.match(/^#(\d+):/);
    if (!m) continue;
    const n = Number(m[1]);
    if (!seen.has(n)) {
      seen.add(n);
      out.push(n);
    }
  }
  return out;
}

function strandedCommitsSinceLastBoundary(root) {
  return revListWithSubjects(root, "HEAD", STAGING_BRANCH).slice(-5);
}

function gitStatus(args, root) {
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8" }).status ?? 0;
  } catch (e) {
    return e.status ?? 1;
  }
}

export function stagingStranded(root) {
  const have = gitOut(["rev-parse", "--verify", "--quiet", STAGING_BRANCH], root);
  if (!have) return { stranded: false, stale: false, cleaned: false };
  if (gitStatus(["merge-base", "--is-ancestor", STAGING_BRANCH, "HEAD"], root) === 0) {
    const cleaned = gitOut(["branch", "-d", STAGING_BRANCH], root) !== null;
    return { stranded: false, stale: true, cleaned };
  }
  return { stranded: true, stale: false, cleaned: false };
}


function makeGh({ ghToken, repoRoot, ghBin = "gh", timeoutMs = GH_TIMEOUT_MS } = {}) {
  const env = { ...process.env };
  if (ghToken) env.GH_TOKEN = ghToken;
  return function gh(args) {
    return new Promise((res, rej) => {
      execFile(ghBin, args, { cwd: repoRoot, env, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
        if (err) {
          err.message = `gh ${args.join(" ")} failed: ${err.message}${stderr ? ` — ${String(stderr).trim()}` : ""}`;
          rej(err);
        } else res(String(stdout));
      });
    });
  };
}

async function ghIssueList(gh) {
  const raw = await gh(["issue", "list", "--state", "open", "--label", "ready-for-agent", "--limit", "100", "--json", "number,title,body,comments"]);
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new Error("gh issue list did not return a JSON array");
  return parsed;
}


async function postAgentNote({ gh, outboxDir, number, errOut }) {
  const path = join(outboxDir, OUTBOX_FILE(number));
  let note;
  try {
    note = readFileSync(path, "utf8").trim();
  } catch {
    return false;
  }
  if (!note) {
    rmSync(path, { force: true });
    return false;
  }
  try {
    await gh(["issue", "comment", String(number), "--body", note]);
    rmSync(path, { force: true });
    return true;
  } catch (e) {
    errOut.write(`AFK queue: posting the agent's note for #${number} failed — ${e?.message ?? e}; the note stays at ${path} and is retried when the ticket is next picked.\n`);
    return false;
  }
}

async function ghBlockedBy(gh, number) {
  const raw = await gh(["api", `repos/{owner}/{repo}/issues/${number}`]);
  const parsed = JSON.parse(raw);
  const deps = parsed?.issue_dependencies_summary;
  if (deps == null) throw new Error(`issue_dependencies_summary missing for #${number} — gh API shape drifted`);
  return Number(deps.blocked_by ?? 0);
}

async function ghIssueState(gh, number) {
  try {
    const raw = await gh(["issue", "view", String(number), "--json", "state"]);
    return JSON.parse(raw)?.state ?? null;
  } catch {
    return null;
  }
}


function stagingAhead(root) {
  const tip = gitOut(["rev-parse", "--verify", "--quiet", STAGING_BRANCH], root);
  if (!tip) return { exists: false, tip: null, count: 0 };
  const c = gitOut(["rev-list", "--count", `HEAD..${STAGING_BRANCH}`], root);
  return { exists: true, tip, count: Number.parseInt(c ?? "0", 10) || 0 };
}

function stagingCommitsAfterSession(root) {
  return gitOut(["rev-list", "--count", `HEAD..${STAGING_BRANCH}`], root);
}

function stagingTip(root) {
  return gitOut(["rev-parse", "--verify", "--quiet", STAGING_BRANCH], root);
}

const isMergeBlockedBug = (issue) => typeof issue?.body === "string" && issue.body.includes(MERGE_BLOCKED_TAG);

function mergeBlockedTips(body) {
  return [...String(body ?? "").matchAll(new RegExp(`${MERGE_BLOCKED_TAG} tip=([0-9a-f]{40})`, "g"))].map((m) => m[1]);
}

function mergeBlockedRefs(body) {
  const refs = [];
  for (const m of String(body ?? "").matchAll(/^refs: ((?:#\d+)(?:, #\d+)*)$/gm)) {
    for (const r of m[1].matchAll(/#(\d+)/g)) {
      const n = Number(r[1]);
      if (!refs.includes(n)) refs.push(n);
    }
  }
  return refs;
}

function mergeBlockedFailures(body) {
  const all = [...String(body ?? "").matchAll(/repair attempts failed: (\d+)/g)].map((m) => Number(m[1]));
  return all.length ? all[all.length - 1] : 0;
}

async function findOpenMergeBlockedBugs(gh) {
  const raw = await gh(["issue", "list", "--state", "open", "--limit", "200", "--json", "number,body,labels"]);
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new Error("gh issue list did not return a JSON array");
  return parsed.filter(isMergeBlockedBug).sort((a, b) => a.number - b.number);
}

const isAgentActionable = (bug) => (bug?.labels ?? []).some((l) => l?.name === "ready-for-agent");

const PARKED_TAG = "afk:parked";
const isParkedBug = (bug) => String(bug?.body ?? "").includes(PARKED_TAG);

function bugForStrand(bugs, tip, root, parked = false) {
  const landed = (t) => gitStatus(["merge-base", "--is-ancestor", t, "HEAD"], root) === 0;
  const inStrand = (t) => !landed(t) && gitStatus(["merge-base", "--is-ancestor", t, tip], root) === 0;
  return bugs.find((bug) => mergeBlockedTips(bug.body).some(inStrand)) ?? (parked ? null : bugs.find((bug) => !isParkedBug(bug))) ?? null;
}

function mergeBlockedRepairStep(kind) {
  if (kind === "untraceable") {
    return (
      `2. A human lands this strand — the landing touches shell no boundary capture can measure (ADR-0061), so no repair session can clear it: run \`bash bin/lib/afksync.sh --preflight\`, then merge \`${STAGING_BRANCH}\` into main yourself (a human's merge never meets the coverage gate, ADR-0060 decision 5), push, and delete \`${STAGING_BRANCH}\`.`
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

function mergeBlockedBody({ tip, count, kind, refs, detail, rejected, watchdog, repairFailures, update, parked = null }) {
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

function mergeBlockedComment({ tip, count, kind, status }) {
  return [
    `The strand persists (tip ${tip.slice(0, 7)}, ${count} commit${count === 1 ? "" : "s"}; classified reason: ${kind}) — this bug is ${status === "filed" ? "filed" : "updated"} by the launcher's exit hook (#267).`,
    `Repair: \`bash bin/lib/afksync.sh --preflight\` first, then re-run \`bin/afk.sh\` (the boundary reconcile-merges a clean non-ff) or work a repair session (merge main INTO \`${STAGING_BRANCH}\`, or rebase \`${STAGING_BRANCH}\` onto main — suite green either way). Never reset/stash the host tree, never \`--no-verify\`, never force-push.`,
  ].join("\n");
}

const REPAIR_RUNBOOK = [
  "Two consecutive repair attempts have failed on this strand — relabeled ready-for-human per the #267 budget; it must not sit silently ready-for-agent forever. Self-contained runbook:",
  "",
  "Preconditions: a clone of this repo, git and an authenticated gh available.",
  "1. `bash bin/lib/afksync.sh --preflight` — expected: exit 0; a refusal names the repair (do exactly that).",
  "2. `git log --oneline main..afk/staging` (the stranded work) vs `git log --oneline afk/staging..main` (main's side).",
  "3. On `afk/staging`: `git merge main` (resolve conflicts) OR `git rebase main` — then `npm test` must be green.",
  "4. On `main`: `git merge --ff-only afk/staging` — expected: a fast-forward; then `git branch -d afk/staging`.",
  "5. Close this bug with the landing sha. Paste any failure output back here.",
  "",
  "Never: reset/stash the host tree, `--no-verify`, force-push, rewriting main's landed history.",
].join("\n");

async function updateMergeBlockedBug({ gh, bug, st, kind, refs, detail, rejected, watchdog, repairFailures, parked = null }) {
  const prevFailures = mergeBlockedFailures(bug.body);
  const failures = prevFailures + repairFailures;
  const haveTip = mergeBlockedTips(bug.body).includes(st.tip);
  await gh(["issue", "comment", String(bug.number), "--body", mergeBlockedComment({ tip: st.tip, count: st.count, kind, status: "updated" })]);
  if (!haveTip || failures !== prevFailures) {
    const section = mergeBlockedBody({ tip: st.tip, count: st.count, kind, refs, detail, rejected, watchdog, repairFailures: failures, update: true, parked });
    await gh(["issue", "edit", String(bug.number), "--body", `${bug.body.trimEnd()}\n\n${section}\n`]);
  }
  return { status: "updated", number: bug.number };
}

async function fileMergeBlockedBug({ gh, st, kind, refs, detail, rejected, watchdog, repairFailures, errOut, parked = null }) {
  const raw = await gh(["issue", "create", "--title", `${MERGE_BLOCKED_TITLE} — ${kind}`, "--body", mergeBlockedBody({ tip: st.tip, count: st.count, kind, refs, detail, rejected, watchdog, repairFailures, update: true, parked }), "--label", mergeBlockedLabel(kind)]);
  const number = Number(String(raw).match(/issues\/(\d+)/)?.[1]);
  errOut.write(`AFK queue: stranded commits on ${parked ? parked.ref : STAGING_BRANCH} (tip ${st.tip.slice(0, 7)}, ${st.count} commit${st.count === 1 ? "" : "s"}) — merge-blocked bug ${Number.isFinite(number) ? `#${number} filed` : "created"} (label ${mergeBlockedLabel(kind)}).\n`);
  return { status: "filed", number: Number.isFinite(number) ? number : null };
}

function strandAhead(root, parked) {
  if (!parked) return stagingAhead(root);
  return { exists: true, tip: parked.parkedTip, count: Number(gitOut(["rev-list", "--count", `HEAD..${parked.parkedTip}`], root)) || 0 };
}

async function fileOrUpdateMergeBlockedBug({ gh, root, kind, detail, rejected, watchdog = null, repairFailures, errOut, parked = null }) {
  const st = strandAhead(root, parked);
  if (!st.exists || st.count === 0) return null;
  const commits = revListWithSubjects(root, "HEAD", parked ? parked.parkedTip : STAGING_BRANCH);
  const refs = orderedIssueNumbers(commits);
  let bugs = [];
  try {
    bugs = await findOpenMergeBlockedBugs(gh);
  } catch (e) {
    errOut.write(`AFK queue: the merge-blocked bug could not be filed — gh failed (${e?.message ?? e}); the refusal record and the guide remain the floor; filing retries on the next invocation while the commits stay stranded.\n`);
    return { status: "blocked", number: null };
  }
  const bug = bugForStrand(bugs, st.tip, root, Boolean(parked));
  try {
    if (bug) return await updateMergeBlockedBug({ gh, bug, st, kind, refs, detail, rejected, watchdog, repairFailures, parked });
    return await fileMergeBlockedBug({ gh, st, kind, refs, detail, rejected, watchdog, repairFailures, errOut, parked });
  } catch (e) {
    errOut.write(`AFK queue: filing the merge-blocked bug failed — ${e?.message ?? e}; the refusal record and the guide remain the floor; filing retries on the next invocation while the commits stay stranded.\n`);
    return { status: "blocked", number: bug?.number ?? null };
  }
}

function tipIsAncestor(tip, root) {
  return gitStatus(["merge-base", "--is-ancestor", tip, "HEAD"], root) === 0;
}

function stagingVanished(st) {
  return !st.exists || st.count === 0;
}

function allRefsClosed(states) {
  return states.length > 0 && states.every((s) => s === "CLOSED");
}

async function closeMergedTipBug({ gh, bug, tips, facts, errOut }) {
  for (const tip of tips) {
    if (!facts.ancestor(tip)) continue;
    const landing = facts.landing();
    const comment =
      `Landed on main in ${landing}: recorded stranded tip ${tip.slice(0, 7)} is now an ancestor of the host branch — the merge-blocked bug closes (the launcher's sweep, #267). ` +
      `Staging cleanup is the boundary's own (\`git branch -d\` after a landing; stale-but-merged tips are cleaned at the next startup).`;
    try {
      await gh(["issue", "close", String(bug.number), "--comment", comment]);
      return bug.number;
    } catch (e) {
      errOut.write(`AFK queue: closing the merge-blocked bug #${bug.number} failed — ${e?.message ?? e}; it stays open and retries at the next startup/pre-pick.\n`);
    }
    return null;
  }
  return null;
}

async function closeDrainedRefsBug({ gh, bug, refs, facts, errOut }) {
  if (refs.length === 0) return null;
  const st = facts.staging();
  if (!stagingVanished(st)) return null;
  const states = await Promise.all(refs.map((n) => ghIssueState(gh, n)));
  if (!allRefsClosed(states)) return null;
  try {
    await gh(["issue", "close", String(bug.number), "--comment", `Staging is ${st.exists ? "empty" : "gone"} and every recorded ticket ref (${refs.map((n) => `#${n}`).join(", ")}) is closed — the rebase repair cell: rewritten tips are never ancestors, the work landed patch-equivalent. Landed on main in ${facts.landing()}. The merge-blocked bug closes (the launcher's sweep, #267).`]);
    return bug.number;
  } catch (e) {
    errOut.write(`AFK queue: closing the merge-blocked bug #${bug.number} failed — ${e?.message ?? e}; it stays open and retries at the next startup/pre-pick.\n`);
  }
  return null;
}

function sweepGitFacts(root) {
  let landingSha = null;
  let stagingState = null;
  const ancestors = new Map();
  return {
    landing: () => {
      if (landingSha === null) landingSha = (gitOut(["rev-parse", "--short", "HEAD"], root) ?? "HEAD").slice(0, 7);
      return landingSha;
    },
    staging: () => {
      if (stagingState === null) stagingState = stagingAhead(root);
      return stagingState;
    },
    ancestor: (tip) => {
      if (!ancestors.has(tip)) ancestors.set(tip, tipIsAncestor(tip, root));
      return ancestors.get(tip);
    },
  };
}

async function sweepOneMergeBlockedBug(gh, bug, facts, errOut) {
  const tips = mergeBlockedTips(bug.body);
  const refs = mergeBlockedRefs(bug.body);
  return (await closeMergedTipBug({ gh, bug, tips, facts, errOut })) ?? (await closeDrainedRefsBug({ gh, bug, refs, facts, errOut }));
}

async function escalateMergeBlockedBug(gh, bug, errOut) {
  if (mergeBlockedFailures(bug.body) < 2 || !isAgentActionable(bug)) return;
  try {
    await gh(["issue", "edit", String(bug.number), "--add-label", "ready-for-human", "--remove-label", "ready-for-agent"]);
    await gh(["issue", "comment", String(bug.number), "--body", REPAIR_RUNBOOK]);
    errOut.write(`AFK queue: two consecutive failed repair attempts on the merge-blocked bug (#${bug.number}) — relabeled ready-for-human with a self-contained runbook.\n`);
  } catch (e) {
    errOut.write(`AFK queue: escalating the merge-blocked bug #${bug.number} failed — ${e?.message ?? e}; it retries at the next sweep.\n`);
  }
}

async function sweepMergeBlockedBugs({ gh, root, errOut }) {
  let bugs = [];
  try {
    bugs = await findOpenMergeBlockedBugs(gh);
  } catch (e) {
    errOut.write(`AFK queue: the merge-blocked sweep could not query the tracker (${e?.message ?? e}) — it retries pre-pick and at the next startup.\n`);
    return [];
  }
  const facts = sweepGitFacts(root);
  const closed = [];
  for (const bug of bugs) {
    const n = await sweepOneMergeBlockedBug(gh, bug, facts, errOut);
    if (n != null) {
      closed.push(n);
      errOut.write(`AFK queue: merge-blocked bug #${n} closed — its strand has landed.\n`);
      continue;
    }
    await escalateMergeBlockedBug(gh, bug, errOut);
  }
  return closed;
}

async function ghCloseOnMerge(gh, number, { head, commits, hostBranch, via = null, rebaseFrom = null }) {
  const lines = commits.map((c) => `- \`${c.short}\` ${c.subject}`);
  const viaLine =
    via === "absorb"
      ? "This boundary first absorbed main into the staging branch (main had moved under the run) — landed via staging absorb."
      : via === "reconcile"
        ? "This boundary landed via the launcher's gated non-ff reconcile merge (read-only merge-tree pre-check; the whole tree passed the landing gate under a hard bound; hooks active) — no agent session was spent on the divergence."
        : via === "rebase"
          ? `This boundary landed via the launcher's gated rebase (ADR-0014 §1: the staging branch was rebased onto main's tip in a throwaway worktree, the rebased tree passed the whole-tree gate, and main fast-forwarded — no merge commit, no agent session was spent on the divergence; pre-rebase tip \`${(rebaseFrom || "").slice(0, 12)}\` → landed \`${(head || "").slice(0, 12)}\`).`
          : "";
  const body = [
    `Landed on main in ${head} — the launcher's boundary sync fast-forwarded ${commits.length} commit${commits.length === 1 ? "" : "s"} from \`${STAGING_BRANCH}\` to \`${hostBranch}\`.`,
    viaLine,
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

export async function pickNext(gh, { repoRoot, tried = new Set(), landed = null } = {}) {
  const open = (await ghIssueList(gh)).sort((a, b) => a.number - b.number);
  if (open.length === 0) return { picked: false, reason: "queue drained" };
  const landedSet = landed ?? landedIssueNumbers(repoRoot);
  let filtered = 0;
  for (const issue of open) {
    if (tried.has(issue.number) || landedSet.has(issue.number) || String(issue.title ?? "").startsWith(MERGE_BLOCKED_TITLE)) {
      filtered++;
      continue;
    }
    const blockedBy = await ghBlockedBy(gh, issue.number);
    if (blockedBy > 0) {
      filtered++;
      continue;
    }
    return { picked: true, issue };
  }
  return { picked: false, reason: "no unblocked, untried ticket" };
}


const SESSION_RULES = [
  "Session contract:",
  "- The ticket body and its comments are already embedded above; `gh` has no credential inside this sandbox, so never run it. Read the source files and the repo conventions in `AGENTS.md`, `GLOSSARY.md` and `docs/agents/` instead.",
  "- Work EXACTLY the ticket in this context block. If it is unlandable (needs decisions or work only a human can make), commit nothing, write the explanation to the outbox note, print `AFK⏸ #<n> blocked` — the issue stays open and the launcher moves on.",
  "- The human-only image path set (`.github/scripts/human-only-paths.json`) is mounted read-only here: an edit, a new file inside a declared directory, a delete, or a rename into, out of or between declared paths fails with a read-only/busy error. That wall IS the ticket being blocked — write the explanation to the outbox note and print `AFK⏸ #<n> blocked`. It is never a wall to work around: no `--no-verify`, no git-index surgery, no rename around it.",
  "- Implement small, then verify on the ladder — in order, every rung green before the next:",
  "  - rung 1 — the ticket's own tests: a change to a surface adds or updates its test, so run the tests of every surface you touched before you commit. Stated, not enforced: there is no test-file→surface map, so no gate or report line claims it as verified — the prompt states it, the session honours it, and the outbox note never grades it.",
  "  - rung 2 — `npm run verify` — the change-scoped mirror: the map in `domains.json` picks the touched domains from your diff (a path no domain owns fails the run — never scope by hand) and it runs their suites plus the always-run cross-domain contract group (~37 s measured for three domains plus the contract group).",
  "  - gate — after committing, `npm run gate` (3.8 s measured), with the shape-gate duty below.",
  "  Whole-tree runs (`--all`, the landing form) belong to the invocation — the launch-end baseline and the boundary's landing gates — never a per-ticket step.",
  "- Commit on the staging branch with the subject `#<n>: <what changed>` — the launcher derives closure from these subjects. If `node_modules` is absent, read `/home/agent/outbox/setup-status.txt` for the provisioning outcome — a missing dependency tree is the environment, not your commit.",
  "- Before committing, review your own work: call the `code-review` skill with the `Review base: <sha>` commit sha printed above as its range and this ticket's text as the spec — never a branch or tag name. Run it after the shape-gate output so the stream is not silent while its subagents work, fix what it finds, and record one line in the outbox note: `review: <n> findings, fixed <m>` or `review: unavailable — <why>`.",
  "- After committing, run the boundary's shape gate — `VERIFY_BASE=$(git merge-base main afk/staging) VERIFY_HEAD=afk/staging bash .github/scripts/verify-local.sh --only health --strict` — and keep committing fixes until it exits 0; record its verdict (green, or the finding) in the outbox note. The boundary re-runs this same check before landing, and a red verdict strands the whole branch on `afk/staging`.",
  "- You NEVER close the ticket: when your commits land on main at the session boundary, the launcher closes it for you with the merge sha. `gh issue close` is forbidden.",
  "- Before ending, write the what-was-done/how-to-verify note to `/home/agent/outbox/<n>.md` (plain Markdown; `<n>` is the ticket number). The launcher posts it as the ticket comment host-side. On a terminal failure write the failure reason to the same note and print `AFK✘ #<n> failed`.",
  "- Print `AFK▶ #<n> <title>` (one line, nothing after the title) when you start; print `AFK✔` NEVER — closure is the launcher's, and its boundary banners render the close.",
  "- Bound every command by runtime, not shape (the bare follower — `tail -f`, `watch`, a never-closing pipe — stays forbidden under `timeout`/`head`): the runner rejects the session after 600s with no line from your stream, and its idle warnings are the human console's, never yours, so anything that may run longer than ~5 minutes runs in the background writing to a file and is checked with bounded `tail -n`/`grep` polls while you do other work — a `timeout` around the whole batch only truncates the result into data that looks real.",
  "- Never leave TODOs or commented-out code; do not push, merge to main, or rebase — the boundary sync lands your work.",
].join("\n");

function previousAttemptLines(note) {
  if (!note) return [];
  const call = note.tool ? `The last call it started was \`${note.tool.name}(${note.tool.args})\`.` : "";
  const named = isWatchdogKill(note.message)
    ? `That rejection is the runner's silence watchdog — 600 s with no line from the session's stream — not a failure of the work the attempt had done. ${call}`
    : call;
  return [
    `**The previous attempt on #${note.ticket} died before it finished (attempt ${note.attempt} of ${note.attempts}, ${note.at}): \`${note.message}\`.**`,
    named,
    "Do not re-run that work in the foreground: anything that can run longer than ~5 minutes runs in the background writing to a file and is polled with bounded `tail -n`/`grep` while you do other work, or is narrowed into smaller bounded steps (#670).",
  ].filter((l) => l !== "");
}

export function buildTicketPrompt({ issue, recentCommits = [], previousAttempt = null, reviewBase = "unavailable" } = {}) {
  const comments = (issue.comments ?? [])
    .map((c) => {
      const who = typeof c.author === "string" ? c.author : (c.author?.login ?? "comment");
      return `- ${who}: ${String(c.body ?? "").trim().slice(0, 2000)}`;
    })
    .join("\n");
  const log = recentCommits.length
    ? recentCommits.map((c) => `- ${c.short} ${c.subject}`).join("\n")
    : "- (none — this session starts from main's tip)";
  return [
    "## AFK session context (generated by the launcher — one ticket per session)",
    "",
    "You are an autonomous coding agent working ONE ticket on branch afk/staging inside an isolated sandbox worktree. The launcher picked this ticket; no other queue entry exists for this session — even if instructions below mention a queue, they predate the one-ticket contract and this context block wins. The launcher cut `afk/staging` once, from the main it saw at launch — a session never re-cuts it and never lands it: the boundary sync lands your work.",
    "",
    `**Ticket #${issue.number}: ${issue.title}**`,
    "",
    String(issue.body ?? "").trim() || "(empty body)",
    comments ? `\n**Ticket comments (oldest first):**\n${comments}` : "",
    "",
    `**Recent afk/staging commits (this invocation's prior sessions):**\n${log}`,
    "",
    ...previousAttemptLines(previousAttempt?.ticket === issue.number ? previousAttempt : null),
    `Review base: ${reviewBase}`,
    SESSION_RULES,
  ]
    .filter((l) => l !== "")
    .join("\n");
}

export function buildAbsorbPrompt({ hostBranch = "main", recentCommits = [] } = {}) {
  const log = recentCommits.length ? recentCommits.map((c) => `- ${c.short} ${c.subject}`).join("\n") : "- (none)";
  return [
    "## AFK absorb session (generated by the launcher — no ticket is assigned)",
    "",
    `While the previous session's commits sat on \`${STAGING_BRANCH}\`, \`${hostBranch}\` moved, so the boundary sync refused the fast-forward. Your job: make \`${STAGING_BRANCH}\` a fast-forward of \`${hostBranch}\` again, inside this worktree.`,
    "",
    `1. Bring \`${hostBranch}\`'s work into this branch — your choice of tool: \`git merge ${hostBranch}\` (resolve any conflicts by hand) or \`git rebase ${hostBranch}\`. The staging branch is host-local and never reaches origin, so a rebase rewrites nothing remote.`,
    "2. Run the test suite (`npm test`) — it must be green either way; the boundary re-verifies the tree before landing.",
    "3. Commit the result (a rebase needs no extra merge commit; a merge does). Never push, never force — and never rewrite or force anything on the host branch.",
    "4. End the session. The launcher's boundary sync then fast-forwards and closes the tickets the merged work belongs to.",
    "",
    "This session references no ticket number: print no AFK▶/AFK⏸/AFK✘ markers, never comment or close an issue.",
    "",
    `**Recent afk/staging commits:**\n${log}`,
  ].join("\n");
}

export function buildRepairPrompt({ bugNumber = null, refusalKind = null, hostBranch = "main", recentCommits = [], previousAttempt = null } = {}) {
  const aim =
    bugNumber != null
      ? `This session repairs merge-blocked bug #${bugNumber} (#267): its recorded commits are stranded on \`${STAGING_BRANCH}\`, and a previous repair attempt failed. You may READ bug #${bugNumber} for its captured refusal output; the launcher closes it when the strand lands — never comment on or close it yourself.`
      : `This session repairs the previous boundary's sync refusal${refusalKind ? ` (classified reason: ${refusalKind})` : ""} (#267): the run's commits are stranded on \`${STAGING_BRANCH}\`. The captured refusal output is in the launcher log / \`.sandcastle/last-sync-refused\`.`;
  const base = buildAbsorbPrompt({ hostBranch, recentCommits }).replace(
    "## AFK absorb session (generated by the launcher — no ticket is assigned)",
    "## AFK repair session (generated by the launcher — no ticket is assigned)",
  );
  return (
    base +
    "\n\n" +
    [
      aim,
      ...previousAttemptLines(previousAttempt),
      "You get exactly one repair attempt this invocation — make the staging branch a fast-forward of main with the suite green, then end; the boundary re-verifies and lands.",
    ].join("\n")
  );
}

function templateBody(repoRoot, fallback) {
  const path = join(resolve(repoRoot), ".sandcastle", "prompt.md");
  if (existsSync(path)) {
    try {
      const body = readFileSync(path, "utf8").trim();
      if (body) return body;
    } catch {
    }
  }
  return fallback;
}

const FALLBACK_BODY = [
  "# AFK run",
  "",
  "Work the ticket in the context block above, then move to the next session the launcher hands you (one ticket per session).",
  "",
  SESSION_RULES,
].join("\n");


function lastAssistantError(sessionLines) {
  for (let i = sessionLines.length - 1; i >= 0; i--) {
    let entry;
    try {
      entry = JSON.parse(sessionLines[i]);
    } catch {
      continue;
    }
    if (entry?.type === "message" && entry.message?.role === "assistant") {
      return entry.message.stopReason === "error" ? entry.message.errorMessage ?? "unknown" : null;
    }
  }
  return null;
}

async function finalTurnError(agent, repoRoot, runResult) {
  try {
    const lastIteration = runResult?.iterations?.[runResult.iterations.length - 1];
    const rawSession = lastIteration?.sessionId
      ? await agent?.sessionStorage?.readHostSession?.(repoRoot, lastIteration.sessionId)
      : undefined;
    if (!rawSession) return null;
    return lastAssistantError(String(rawSession).trimEnd().split("\n"));
  } catch {
    return null;
  }
}


function parseCountSetting(raw) {
  const s = String(raw ?? "").trim();
  if (s === "") return { value: null, invalid: false };
  return /^\d+$/.test(s) ? { value: Number.parseInt(s, 10), invalid: false } : { value: null, invalid: true, raw: s };
}

function maxTicketsSetting(raw) {
  const parsed = parseCountSetting(raw);
  if (parsed.invalid) {
    return {
      value: DEFAULT_MAX_TICKETS,
      warning: `AFK queue: AFK_MAX_TICKETS=${parsed.raw} is not a non-negative integer — treating this invocation as unlimited`,
    };
  }
  return { value: parsed.value ?? DEFAULT_MAX_TICKETS, warning: null };
}

function maxMinutesSetting(raw) {
  const parsed = parseCountSetting(raw);
  if (parsed.invalid) {
    return {
      value: DEFAULT_MAX_MINUTES,
      warning: `AFK queue: AFK_MAX_MINUTES=${parsed.raw} is not a non-negative integer — using the default ${DEFAULT_MAX_MINUTES} minutes`,
    };
  }
  return { value: parsed.value ?? DEFAULT_MAX_MINUTES, warning: null };
}

export function boundaryFloorSecs({ wholeTreeSecs, shapeSecs = 0, deepSecs = 0 }) {
  const p3Secs = shapeSecs + P3_WORST_CASE_RUNS * wholeTreeSecs + deepSecs;
  const p4Secs = P4_WORST_CASE_RUNS * wholeTreeSecs;
  return {
    secs: p3Secs + p4Secs,
    p3Secs,
    p4Secs,
    wholeTreeSecs,
    shapeSecs,
    deepSecs,
    arithmetic:
      `P3 ${p3Secs}s (shape gate ${shapeSecs}s + whole-tree gate ${P3_WORST_CASE_RUNS}×${wholeTreeSecs}s + deep gate ${deepSecs}s) + ` +
      `P4 ${p4Secs}s (${P4_WORST_CASE_RUNS} whole-tree runs × ${wholeTreeSecs}s — a rebase attempt that loses the race, then the reconcile fallback)`,
  };
}

function candidateWholeTreeMeasurement(record) {
  if (!record || record.skipped || !record.durations || record.host?.reused) return null;
  const secs = record.durations.hostSecs;
  if (!Number.isFinite(secs) || secs < 0) return null;
  return { secs, source: "the landing candidate's fresh host run" };
}

async function baselinePhase({ root, baselineGate, ghFn, turn, state, summary, night, now, errOut, out, stop }) {
  let baseline = null;
  try {
    baseline = await runHostBaseline({ root, gate: baselineGate ?? defaultBaselineGate(process.env), gh: ghFn, now, errOut });
    night.baseline = phaseFacts(baseline);
    if (baseline.refusal) {
      state.lastRefusal = baseline.refusal;
      if (baseline.record?.verdict === "red-suite" && !baseline.record?.note) {
        const repair = await runMainRedRepair({ root, gh: ghFn, turn, baseline, state, summary, errOut, out });
        if (!repair.ok) return { stopped: true, exit: stop(repair.stopReason, 1) };
      } else {
        return { stopped: true, exit: stop(baseline.stopReason, 1) };
      }
    }
  } catch (e) {
    errOut.write(`AFK queue: the host baseline phase crashed (${e?.message ?? e}) — the tree is unchecked, so the night stops rather than writing on it.\n`);
    state.lastRefusal = { kind: "unknown", detail: `host baseline phase crashed: ${e?.message ?? e}` };
    night.baseline = { crashed: String(e?.message ?? e) };
    return { stopped: true, exit: stop("host baseline crashed — no ticket session starts", 1) };
  }
  return { baseline, stopped: false };
}

async function repairRedProbe({ root, sandbox, hooks, probeGate, probeSandbox, baseline, night, now, errOut, out, outboxDir, state, summary, gh, turn, probe, runProbe, stop }) {
  state.probeRepairUsed = true;
  const repair = await runProbeRedRepair({ root, gh, turn, state, summary, errOut, out, probe });
  if (!repair.ok) return { stopped: true, exit: stop(repair.stopReason, 1) };
  night.probeRepair = { firstVerdict: probe.record?.verdict ?? "red", firstFailure: probeRedSummary(probe.record), issueNumber: repair.issueNumber };
  errOut.write(`AFK queue: the probe-red repair landed via the boundary — the container probe runs once more on the repaired tree; its verdict is the launch's claim about the container.\n`);
  let again = null;
  try {
    again = await runProbe();
  } catch (e) {
    errOut.write(`AFK queue: the re-probe after the repair crashed (${e?.message ?? e}) — the container is unchecked on the repaired tree, so no ticket session starts.\n`);
    return { stopped: true, exit: stop("container probe crashed on the re-probe after the probe-red repair — no ticket session starts", 1) };
  }
  night.probe = phaseFacts(again);
  night.probeRecord = again?.record ?? null;
  if (!again.refusal) return { probe: again, stopped: false };
  const declared = declaredRedBaseline(root, again.record);
  const path = writeDeclaredRed(root, declared, { issueNumber: repair.issueNumber, firstFailure: probeRedSummary(probe.record) });
  state.declaredRed = declared;
  night.declaredRed = { ...declared, file: path, issueNumber: repair.issueNumber };
  errOut.write(
    `AFK queue: the container is still red after the repair (${probeRedSummary(again.record)}) — declared red for this night: work continues, and a landing is refused when the container's failing set grows beyond { steps: [${declared.steps.join(", ")}], tests: [${declared.tests.join(", ")}] } (.sandcastle/${DECLARED_RED_FILE}). Only a NEW failure may not publish.\n`,
  );
  if (turn?.syncArgs) {
    turn.syncArgs.declaredRed = {
      baseline: declared,
      check: declaredRedCheck({
        root,
        gate: probeGate ?? defaultProbeGate(process.env),
        createSandbox: probeSandbox ?? defaultProbeSandbox,
        sandbox,
        hooks,
        now,
        errOut,
        outboxDir,
        baseline: declared,
      }),
    };
  }
  return { probe: again, stopped: false, declaredRed: true };
}

async function probePhase({ root, sandbox, hooks, probeGate, probeSandbox, baseline, night, now, errOut, out, outboxDir, state, summary, gh, turn, stop }) {
  const runProbe = () =>
    runContainerProbe({
      root,
      sandbox,
      hooks,
      gate: probeGate ?? defaultProbeGate(process.env),
      createSandbox: probeSandbox ?? defaultProbeSandbox,
      baseline,
      now,
      errOut,
      outboxDir,
    });
  let probe = null;
  try {
    probe = await runProbe();
  } catch (e) {
    errOut.write(`AFK queue: the container probe phase crashed (${e?.message ?? e}) — the container is unchecked, so the night stops rather than writing in it.\n`);
    state.lastRefusal = { kind: "unknown", detail: `container probe phase crashed: ${e?.message ?? e}` };
    night.probe = { crashed: String(e?.message ?? e) };
    return { stopped: true, exit: stop("container probe crashed — no ticket session starts", 1) };
  }
  night.probe = phaseFacts(probe);
  night.probeRecord = probe?.record ?? null;
  if (!probe.refusal) return { probe, stopped: false };
  state.lastRefusal = probe.refusal;
  if (!probeRepairable(probe, state)) return { stopped: true, exit: stop(probe.stopReason, 1) };
  return await repairRedProbe({ root, sandbox, hooks, probeGate, probeSandbox, baseline, night, now, errOut, out, outboxDir, state, summary, gh, turn, probe, runProbe, stop });
}

function candidateRemainingSecs({ minutesValue, startedAt, now }) {
  return minutesValue > 0 ? Math.max(0, Math.round((minutesValue * MS_PER_MINUTE - (now() - startedAt)) / 1000)) : null;
}

function candidateFloorSkip({ floor, remainingBeforeCandidate, night, errOut }) {
  const why = `the boundary floor (${floor.secs}s) reserves the remaining ${remainingBeforeCandidate}s — the candidate is diagnostic and never eats the boundary's reserve`;
  night.candidate = { skipped: why, skippedForFloor: true };
  errOut.write(`AFK queue: the landing-candidate phase is skipped — ${why}.\n`);
  return { floor, stopped: false };
}

function candidatePhaseFacts(candidate) {
  if (candidate.record?.skipped) return { skipped: candidate.record.skipped.why };
  return {
    verdicts: candidate.record?.verdicts ?? null,
    durations: candidate.record?.durations ?? null,
    refusal: candidate.refusal ? candidate.stopReason : null,
    declaredRed: candidate.declaredRed ?? null,
  };
}

function candidateCrash({ e, state, night, errOut, stop }) {
  errOut.write(`AFK queue: the landing-candidate phase crashed (${e?.message ?? e}) — the candidate tree is unchecked, so the night stops rather than writing on it.\n`);
  state.lastRefusal = { kind: "unknown", detail: `landing-candidate phase crashed: ${e?.message ?? e}` };
  night.candidate = { crashed: String(e?.message ?? e) };
  return { stopped: true, exit: stop("landing candidate crashed — no ticket session starts", 1) };
}

async function candidatePhase({ root, sandbox, hooks, probeGate, probeSandbox, suiteGate, baseline, probe, turn, state, night, now, errOut, out, outboxDir, minutesValue, startedAt, initialFloor, computeFloor, stop }) {
  let floor = initialFloor;
  const remainingBeforeCandidate = candidateRemainingSecs({ minutesValue, startedAt, now });
  if (remainingBeforeCandidate !== null && remainingBeforeCandidate < floor.secs) {
    return candidateFloorSkip({ floor, remainingBeforeCandidate, night, errOut });
  }
  try {
    const candidate = await runLandingCandidate({
      root,
      sandbox,
      hooks,
      gate: probeGate ?? defaultProbeGate(process.env),
      createSandbox: probeSandbox ?? defaultProbeSandbox,
      hostGate: suiteGate ?? defaultSuiteGate(process.env),
      baseline,
      probe,
      turn,
      state,
      now,
      errOut,
      outboxDir,
    });
    night.candidateRecord = candidate.record ?? null;
    night.candidate = candidatePhaseFacts(candidate);
    if (candidate.declaredRed) night.declaredRed = candidate.declaredRed;
    if (candidate.refusal) {
      state.lastRefusal = candidate.refusal;
      return { stopped: true, exit: stop(candidate.stopReason, 1) };
    }
    floor = computeFloor(candidate);
    night.floor = floor;
  } catch (e) {
    return candidateCrash({ e, state, night, errOut, stop });
  }
  return { floor, stopped: false };
}

function floorMeasurements({ baseline, candidate }) {
  const out = [];
  const baselineSecs = baseline?.record?.durationSecs;
  if (Number.isFinite(baselineSecs) && baselineSecs >= 0) out.push({ secs: baselineSecs, source: "the host baseline's system-full run" });
  const candidateMeasurement = candidateWholeTreeMeasurement(candidate?.record);
  if (candidateMeasurement) out.push(candidateMeasurement);
  return out.sort((a, b) => b.secs - a.secs);
}

function computeInvocationFloor({ root, baseline, candidate, suiteGate, shapeGate, deepGate, deepDefaults, landed }) {
  const suite = suiteGate ?? defaultSuiteGate(process.env);
  const shape = shapeGate ?? defaultShapeGate();
  const deep = deepGate ?? deepDefaults;
  const measured = floorMeasurements({ baseline, candidate })[0] ?? null;
  const deepSecs = deepGateRequired({ root, branch: STAGING_BRANCH, gate: deep, landedTickets: landed, extraTickets: 1 }) ? deep.timeoutSecs : 0;
  const floor = boundaryFloorSecs({
    wholeTreeSecs: measured?.secs ?? suite.timeoutSecs,
    shapeSecs: shape.timeoutSecs,
    deepSecs,
  });
  floor.measurement = measured
    ? `${measured.source} — the worst host whole-tree run this invocation`
    : `nothing measured yet — the whole-tree gate's own bound (${suite.timeoutSecs}s) stands in`;
  return floor;
}

function pendingSessionNames(state) {
  const names = [];
  if (state.retryAction) names.push("the queued ticket retry");
  if (state.repairPending) names.push("the repair session");
  if (state.pendingAbsorb) names.push("the absorb session");
  return names;
}

function floorStopAction({ state, maxMinutes, floor, now }) {
  if (!floor || maxMinutes <= 0) return null;
  const elapsedMs = now() - state.startedAt;
  const budgetMs = maxMinutes * MS_PER_MINUTE;
  if (elapsedMs + floor.secs * 1000 <= budgetMs) return null;
  const remainingSecs = Math.max(0, Math.round((budgetMs - elapsedMs) / 1000));
  const pending = pendingSessionNames(state);
  return {
    mode: "stop",
    stopReason: `the boundary floor reserves ${floor.secs}s of the AFK_MAX_MINUTES budget (${maxMinutes} min — ${remainingSecs}s left): no further ticket session starts${pending.length > 0 ? `; not started: ${pending.join(", ")}` : ""}`,
    exitCode: 0,
    stopKind: "floor",
  };
}

function parseNonNegative(v, fallback) {
  const s = String(v ?? "").trim();
  return /^\d+$/.test(s) ? Number.parseInt(s, 10) : fallback;
}

function summaryLine(summary, stopReason, strandedPiece = "", phasesPieceText = "") {
  return `AFK queue summary — landed ${summary.landed} · skipped ${summary.skipped} · absorbed ${summary.absorbed} · failed ${summary.failed}${strandedPiece}${phasesPieceText} · stop: ${stopReason}`;
}

function sessionCountText(n, label) {
  return `${n} ${label}${n === 1 ? "" : "s"}`;
}

function sessionsPiece(sessions) {
  return [["ticket", "ticket session"], ["repair", "repair session"], ["absorb", "absorb session"]]
    .filter(([key]) => sessions[key] > 0)
    .map(([key, label]) => sessionCountText(sessions[key], label))
    .join(" + ");
}

function phasesPiece(night) {
  const bits = [];
  if (night.candidate?.skippedForFloor) bits.push("candidate skipped — the boundary floor reserve");
  const ran = sessionsPiece(night.sessions);
  if (ran) bits.push(ran);
  if (night.p2Stop) bits.push(`tickets ${night.p2Stop}`);
  return bits.length > 0 ? ` · ${bits.join(" · ")}` : "";
}

export function hostOnlyRefusal(kind) {
  return ["capability", "capture"].includes(kind ?? "unknown");
}

function loopState(startedAt) {
  return {
    startedAt,
    tried: new Set(),
    landed: new Set(),
    tickets: 0,
    pendingAbsorb: false,
    absorbUsed: false,
    repairExtraUsed: false,
    probeRepairUsed: false,
    repairPending: false,
    repairBugNumber: null,
    boundaryVia: null,
    lastRefusal: null,
    repairFailures: 0,
    strand: null,
    carriedFailures: 0,
    startupStop: null,
    retryAction: null,
    retryAttempts: 0,
    lastRejection: null,
    envStreak: null,
    lastWatchdog: null,
    resyncPending: false,
    consecutiveFailures: 0,
    consecutiveRefusals: 0,
    refusalStopReason: null,
  };
}

async function sweepStartupBugs({ gh, root, errOut }) {
  try {
    await sweepMergeBlockedBugs({ gh, root, errOut });
  } catch (e) {
    errOut.write(`AFK queue: the startup merge-blocked sweep failed (${e?.message ?? e}) — it retries pre-pick; the invocation continues.\n`);
  }
}

function cleanStartupStrand({ startState, errOut }) {
  if (startState.stranded) return false;
  if (startState.stale && startState.cleaned) {
    errOut.write(`AFK queue: a stale staging branch (already merged into main) was removed — \`${STAGING_BRANCH}\` is fully on main.\n`);
  }
  return true;
}

async function startupBoundarySync({ syncArgs, state, errOut }) {
  let startup = null;
  try {
    startup = await endOfRunSync({ ...syncArgs, deleteOnSuccess: true });
  } catch (e) {
    errOut.write(`AFK queue: the startup boundary sync crashed (${e?.message ?? e}) — treating it as a refusal; the exit hook files the merge-blocked bug.\n`);
    state.lastRefusal = { kind: "unknown", detail: `startup sync crashed: ${e?.message ?? e}` };
  }
  return startup;
}

function absorbStartupOutcome({ startup, state, summary, errOut }) {
  if (startup?.outcome === "synced") {
    summary.landed++;
    state.strand = null;
    state.carriedFailures = 0;
    errOut.write("AFK queue: the stranded commits landed via the boundary's own sync (fast-forward or gated reconcile merge) — no absorb session needed.\n");
    return;
  }
  if (startup?.outcome === "refused" || startup === null) {
    if (startup?.outcome === "refused") state.lastRefusal = { kind: startup.kind ?? "unknown", detail: startup.detail ?? startup.kind };
    const kind = state.lastRefusal?.kind ?? "unknown";
    if (hostOnlyRefusal(kind)) {
      summary.failed++;
      state.startupStop = {
        stopReason: `sync refused (${kind}) at startup — the host cannot land, so no session is spent`,
        exitCode: 1,
      };
      errOut.write(
        `AFK queue: ${STAGING_BRANCH} is stranded and the boundary's own sync refused (${kind}) — that refusal is not something a session can repair, so the invocation stops here rather than spending one and re-running the whole-tree gate.\n`,
      );
      return;
    }
    state.pendingAbsorb = true;
    errOut.write(
      `AFK queue: ${STAGING_BRANCH} is stranded and the boundary's own sync refused (${kind}) — the first session absorbs main into the staging branch (merge or rebase) before any pick.\n`,
    );
  }
}

async function startupReconcile({ gh, root, syncArgs, state, summary, errOut }) {
  await sweepStartupBugs({ gh, root, errOut });
  const startState = stagingStranded(root);
  if (cleanStartupStrand({ startState, errOut })) return;
  const tip = gitOut(["rev-parse", "--verify", "--quiet", STAGING_BRANCH], root);
  await seedStartupStrand({ root, state, carried: async () => mergeBlockedFailures((bugForStrand(await findOpenMergeBlockedBugs(gh), tip, root) ?? {}).body) });
  const startup = await startupBoundarySync({ syncArgs, state, errOut });
  absorbStartupOutcome({ startup, state, summary, errOut });
}

async function drainedQueueRepair({ state, gh, errOut }) {
  try {
    const bugs = await findOpenMergeBlockedBugs(gh);
    const actionable = bugs.find((b) => !state.tried.has(b.number) && isAgentActionable(b));
    if (!actionable) return null;
    state.tried.add(actionable.number);
    state.repairBugNumber = actionable.number;
    state.repairExtraUsed = true;
    errOut.write(`AFK queue: no next ticket, but merge-blocked bug #${actionable.number} is open — running ONE repair session for the stranded commits before ending.\n`);
    return actionable;
  } catch (e) {
    errOut.write(`AFK queue: the merge-blocked guard could not query the tracker (${e?.message ?? e}) — the invocation ends normally.\n`);
    return null;
  }
}

function repairResumeAction(state) {
  if (!state.repairPending) return null;
  state.repairPending = false;
  state.repairBugNumber = null;
  state.retryAttempts = 0;
  return { mode: "repair", pick: null, repairBug: null };
}

function retryAction(state) {
  if (!state.retryAction) return null;
  const a = state.retryAction;
  state.retryAction = null;
  return a;
}

function resyncAction(state) {
  if (!state.resyncPending) return null;
  state.resyncPending = false;
  return { mode: "resync", pick: null, repairBug: null };
}

function absorbAction(state) {
  if (!state.pendingAbsorb) return null;
  if (state.absorbUsed) {
    state.pendingAbsorb = false;
    state.retryAttempts = 0;
    state.consecutiveFailures++;
    state.consecutiveRefusals++;
    state.refusalStopReason = "absorb failed — the staging branch still refuses to fast-forward; the repair guide is above";
    const stopped = refusalStop(state);
    return stopped ? { mode: "stop", stopReason: stopped.stopReason, exitCode: stopped.exitCode } : null;
  }
  state.absorbUsed = true;
  return { mode: "absorb", pick: null, repairBug: null };
}

function ticketBudgetAction(state, maxTickets) {
  if (maxTickets > 0 && state.tickets >= maxTickets) {
    return { mode: "stop", stopReason: `AFK_MAX_TICKETS reached (${state.tickets} ticket session${state.tickets === 1 ? "" : "s"} this invocation)`, exitCode: 0 };
  }
  return null;
}

async function pickOrStop({ gh, root, state, errOut }) {
  try {
    return { pick: await pickNext(gh, { repoRoot: root, tried: state.tried, landed: state.landed }) };
  } catch (e) {
    errOut.write(`AFK queue: the pick failed — ${e?.message ?? e}\n`);
    return { action: { mode: "stop", stopReason: "queue query failed", exitCode: 1 } };
  }
}

async function drainedQueueAction({ state, gh, pick, errOut }) {
  if (state.consecutiveRefusals > 0) return { mode: "stop", stopReason: state.refusalStopReason, exitCode: 1 };
  const repairBug = state.repairExtraUsed ? null : await drainedQueueRepair({ state, gh, errOut });
  if (repairBug) return { mode: "repair", pick: null, repairBug };
  return { mode: "stop", stopReason: pick.reason, exitCode: 0 };
}

function wallClockAction(state, maxMinutes, now) {
  if (maxMinutes <= 0) return null;
  if (now() - state.startedAt < maxMinutes * MS_PER_MINUTE) return null;
  return { mode: "stop", stopReason: `AFK_MAX_MINUTES budget reached (${maxMinutes} min this invocation)`, exitCode: 0, stopKind: "deadline" };
}

function earlyAction({ state, maxTickets, maxMinutes, floor, now }) {
  const budget = wallClockAction(state, maxMinutes, now);
  if (budget) return budget;
  const floorStop = floorStopAction({ state, maxMinutes, floor, now });
  if (floorStop) return resyncAction(state) ?? floorStop;
  return retryAction(state) ?? resyncAction(state) ?? repairResumeAction(state) ?? absorbAction(state) ?? ticketBudgetAction(state, maxTickets);
}

async function nextAction({ state, maxTickets, maxMinutes, floor, now, gh, root, errOut }) {
  const early = earlyAction({ state, maxTickets, maxMinutes, floor, now });
  if (early) return early;
  const { pick, action } = await pickOrStop({ gh, root, state, errOut });
  if (action) return action;
  if (pick.picked) {
    state.tried.add(pick.issue.number);
    state.tickets++;
    return { mode: "ticket", pick, repairBug: null };
  }
  return drainedQueueAction({ state, gh, pick, errOut });
}

function composePrompt({ mode, pick, repairBugNumber, lastRefusal, lastRejection, recent, template, reviewBase }) {
  if (mode === "absorb") return buildAbsorbPrompt({ recentCommits: recent }) + "\n\n" + template;
  if (mode === "repair") {
    return buildRepairPrompt({ bugNumber: repairBugNumber, refusalKind: lastRefusal?.kind ?? null, recentCommits: recent, previousAttempt: lastRejection }) + "\n\n" + template;
  }
  return buildTicketPrompt({ issue: pick.issue, recentCommits: recent, previousAttempt: lastRejection, reviewBase }) + "\n\n" + template;
}

function progressReset(state) {
  state.strand = null;
  state.consecutiveFailures = 0;
  state.consecutiveRefusals = 0;
  state.refusalStopReason = null;
  state.retryAction = null;
  state.retryAttempts = 0;
  state.lastRejection = null;
  state.envStreak = null;
  state.lastWatchdog = null;
}

function noProgressStop(state, why) {
  return {
    next: "stop",
    stopReason: `${MAX_CONSECUTIVE_FAILURES} sessions in a row made no progress — ${why}`,
    exitCode: 1,
  };
}

function refusalStop(state) {
  if (state.consecutiveRefusals >= MAX_CONSECUTIVE_REFUSALS) {
    return { next: "stop", stopReason: state.refusalStopReason, exitCode: 1 };
  }
  if (state.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
    return noProgressStop(state, "the boundary cannot land the work");
  }
  return null;
}

async function cleanupRefusedOutcome({ action, mode, state, summary, syncArgs, errOut, cleanup, detail, startTip, watchdog, turn }) {
  const refusal = { kind: cleanup.kind ?? "unknown", detail: cleanup.detail ?? cleanup.kind, rejected: detail, watchdog };
  state.lastRefusal = refusal;
  if (mode === "ticket") noteStrand(state, action.pick?.issue?.number, startTip);
  const early = await earlyRefusalOutcome({ turn, state, summary, refusal, failures: state.repairFailures, file: fileOrUpdateMergeBlockedBug });
  if (early) return early;
  const blame = refusalBlame({ root: syncArgs.repoRoot, startTip, refusal });
  if (blame.own.length > 0) errOut.write(forbiddenWorkWarning(blame.own));
  if (blame.verdict === "inherited") {
    errOut.write(`AFK queue: ${refusalAttributionText(refusal.kind, blame)}\n`);
    return { next: "unlanded" };
  }
  summary.failed++;
  if (blame.verdict === "own") {
    state.consecutiveFailures++;
    state.consecutiveRefusals++;
    state.pendingAbsorb = false;
    state.retryAttempts = 0;
    state.refusalStopReason = refusalAttributionText(refusal.kind, blame);
    return refusalStop(state) ?? { next: "continue" };
  }
  const stop = refusalAttributionText(refusal.kind, blame);
  errOut.write(`AFK queue: ${stop}\n`);
  return { next: "stop", stopReason: stop, exitCode: 1 };
}

async function landFailedSessionWork({ action, mode, state, summary, syncArgs, errOut, stopReason, detail, startTip, watchdog = null, turn }) {
  state.lastRefusal = { kind: "unknown", detail, watchdog };
  const cleanup = await endOfRunSync({ ...syncArgs, deleteOnSuccess: false });
  if (cleanup.outcome === "refused") {
    if (mode !== "ticket") state.repairFailures++;
    return cleanupRefusedOutcome({ action, mode, state, summary, syncArgs, errOut, cleanup, detail, startTip, watchdog, turn });
  }
  if (cleanup.outcome === "synced") {
    summary.landed++;
    progressReset(state);
    errOut.write(`AFK queue: ${stopReason} — the work the session did commit landed anyway, so the queue moves on.\n`);
    return { next: "continue" };
  }
  return { next: "unlanded" };
}

async function landedOrEnvStop({ action, state, kind, detail, ...rest }) {
  const landed = kind === "unreviewed" ? { next: "unlanded" } : await landFailedSessionWork({ action, mode: action.mode, state, detail, ...rest });
  if (landed.next !== "unlanded") return landed;
  return noteRejectionSignature(state, action, detail) ?? landed;
}

async function failedSessionOutcome({
  action,
  state,
  summary,
  syncArgs,
  errOut,
  stopReason,
  detail,
  startTip,
  sessionRetries,
  retryBackoffMs,
  sleep,
  watchdog = null, turn, kind = null,
}) {
  const landed = await landedOrEnvStop({ action, state, summary, syncArgs, errOut, stopReason, detail, startTip, watchdog, turn, kind });
  if (landed.next !== "unlanded") return landed;
  if (action.mode === "ticket" && state.retryAttempts < sessionRetries) {
    state.retryAttempts++;
    state.retryAction = action;
    if (retryBackoffMs > 0) await sleep(retryBackoffMs);
    errOut.write(
      `AFK queue: ${stopReason} on #${action.pick.issue.number} — retrying the same ticket (attempt ${state.retryAttempts + 1} of ${sessionRetries + 1}).\n`,
    );
    return { next: "continue" };
  }
  return exhaustedOutcome({ action, state, summary, syncArgs, errOut, stopReason, kind });
}

function exhaustedOutcome({ action, state, summary, syncArgs, errOut, stopReason, kind }) {
  state.retryAttempts = 0;
  state.lastRejection = null;
  summary.failed++;
  state.consecutiveFailures++;
  if (state.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
    return noProgressStop(state, action.mode === "ticket" ? "every ticket in a row exhausted its attempts" : "the boundary cannot land the work");
  }
  if (kind === "unreviewed") parkUnreviewed({ root: syncArgs.repoRoot, ticket: action.pick.issue.number, startTip: state.ticketStartTip, errOut });
  if (action.mode === "ticket") {
    errOut.write(`AFK queue: ${stopReason} on #${action.pick.issue.number} — it stays open; the queue moves on.\n`);
    return { next: "continue" };
  }
  state.resyncPending = true;
  errOut.write(`AFK queue: ${stopReason} — the landing is retried without a session before the queue moves on.\n`);
  return { next: "continue" };
}

async function blockedSkip({ ticket, denial, postNote, state, summary, errOut }) {
  errOut.write(blockedLine({ ticket, denial }));
  if (postNote) await postNote();
  summarySkip(state, summary);
  return { next: "continue" };
}

async function rejectedOutcome({ rejected, blocked, watchdog, errOut }) {
  if (blocked) return blockedSkip(blocked);
  const why = rejected?.message ?? rejected;
  errOut.write(`AFK run rejected: ${why}\n`);
  if (watchdog) await postWatchdogNote(watchdog.postNote, errOut);
  return { next: "failed", stopReason: "run rejected", detail: `run rejected: ${why}` };
}

async function noCommits({ blocked, mode, state, summary, errOut }) {
  if (blocked) return blockedSkip(blocked);
  if (mode === "ticket") {
    summarySkip(state, summary);
    return { next: "continue" };
  }
  state.repairFailures++;
  state.resyncPending = true;
  errOut.write(`AFK queue: the ${mode} session produced no commits — the landing is retried without a session before the queue moves on.\n`);
  return { next: "continue" };
}

async function guardRun({ rejected, runResult, mode, ticket, denial, watchdog = null, reviewed = true, observed = true, postNote, agent, root, state, summary, errOut }) {
  const blocked = denial && mode === "ticket" ? { ticket, denial, postNote, state, summary, errOut } : null;
  if (rejected) return rejectedOutcome({ rejected, blocked, watchdog: watchdog ? { ...watchdog, postNote } : null, errOut });
  if (postNote) await postNote();
  return guardCommits({ runResult, mode, ticket, reviewed, observed, agent, root, state, summary, errOut, blocked });
}

async function guardCommits({ runResult, mode, ticket, reviewed = true, observed = true, agent, root, state, summary, errOut, blocked }) {
  const turnError = await finalTurnError(agent, root, runResult);
  if (turnError) {
    errOut.write(`AFK guard: final model turn errored (${turnError}) — syncing what landed before the ticket's fate is decided.\n`);
    return { next: "failed", stopReason: "errored final turn", detail: `final model turn errored: ${turnError}` };
  }
  const aheadCount = stagingCommitsAfterSession(root);
  if (aheadCount === null || aheadCount === "0") return noCommits({ blocked, mode, state, summary, errOut });
  return unreviewedOutcome({ mode, reviewed, observed, ticket, root, state, summary, errOut }) ?? { next: "sync" };
}

function summarySkip(state, summary) {
  summary.skipped++;
  state.pendingAbsorb = false;
  state.consecutiveFailures = 0;
  state.retryAttempts = 0;
  state.lastRejection = null;
}

function syncedOutcome({ sync, mode, state, summary }) {
  if (mode === "absorb") summary.absorbed++;
  else if ((sync?.commits ?? 1) > 0) summary.landed++;
  progressReset(state);
  state.pendingAbsorb = false;
  return { next: "continue" };
}

function nothingToSyncOutcome({ mode, summary }) {
  if (mode !== "resync") summary.skipped++;
  return { next: "continue" };
}

function nonFfOutcome({ sync, mode, state, summary, errOut }) {
  if (mode !== "absorb" && !state.pendingAbsorb) {
    if (mode === "repair") state.repairFailures++;
    state.pendingAbsorb = true;
    errOut.write(
      `AFK queue: the boundary refused the fast-forward (the gated reconcile found a conflict) — the next session absorbs main into ${STAGING_BRANCH} (merge or rebase), then the boundary lands.\n`,
    );
    return { next: "continue" };
  }
  return refusedOutcome({ sync, mode, state, summary });
}

function repairOutcome({ sync, mode, state, errOut }) {
  if (mode !== "ticket") state.repairFailures++;
  state.repairExtraUsed = true;
  state.repairPending = true;
  errOut.write(
    `AFK queue: the boundary refused (${sync.kind ?? "unknown"}) — exactly one repair session is spent on it this invocation; the budget is then spent.\n`,
  );
  return { next: "continue" };
}

function refusedOutcome({ sync, mode, state, summary }) {
  if (mode !== "ticket") state.repairFailures++;
  summary.failed++;
  state.consecutiveFailures++;
  state.consecutiveRefusals++;
  state.pendingAbsorb = false;
  state.retryAttempts = 0;
  state.refusalStopReason = `sync refused (${sync.kind ?? "unknown"}) — this session's commits are safe on ${STAGING_BRANCH}; the repair guide is above`;
  return refusalStop(state) ?? { next: "continue" };
}

async function applySyncOutcome({ sync, mode, state, summary, errOut, turn }) {
  if (sync.outcome === "synced") return syncedOutcome({ sync, mode, state, summary });
  if (sync.outcome === "nothing-to-sync") return nothingToSyncOutcome({ mode, summary });
  state.lastRefusal = { kind: sync.kind ?? "unknown", detail: sync.detail ?? sync.kind };
  const early = await earlyRefusalOutcome({ turn, state, summary, refusal: state.lastRefusal, failures: state.repairFailures + Number(mode !== "ticket"), file: fileOrUpdateMergeBlockedBug });
  if (early) return early;
  if (sync.kind === "non-ff") return nonFfOutcome({ sync, mode, state, summary, errOut });
  if (mergeBlockedLabel(sync.kind ?? "unknown") === "ready-for-agent" && !state.repairExtraUsed) return repairOutcome({ sync, mode, state, errOut });
  return refusedOutcome({ sync, mode, state, summary });
}

function landedVia(viaParam, boundaryVia) {
  if (viaParam === "reconcile" || viaParam === "rebase") return viaParam;
  return boundaryVia === "absorb" ? "absorb" : null;
}

async function closeLandedTicket({ gh, state, out, errOut, head, commits, hostBranch, viaParam, rebaseFrom, n }) {
  const issueState = await ghIssueState(gh, n);
  if (issueState == null) {
    errOut.write(`AFK queue: tracker state for #${n} unavailable — leaving it open for the push straggler check.\n`);
    return;
  }
  if (issueState !== "OPEN") return;
  const via = landedVia(viaParam, state.boundaryVia);
  if (await ghCloseOnMerge(gh, n, { head, commits, hostBranch, via, rebaseFrom })) {
    out.write(`AFK✔ #${n} closed on merge (${head.slice(0, 7)})\n`);
  } else {
    errOut.write(`AFK queue: closing #${n} failed — it stays open; the push straggler check closes it after the next landing.\n`);
  }
}

async function closeLandedTickets({ gh, root, state, out, errOut, preMergeHead, head, hostBranch, via: viaParam, rebaseFrom, deepMinTickets }) {
  if (!preMergeHead || !head || preMergeHead === head) return;
  const commits = revListWithSubjects(root, preMergeHead, head);
  for (const n of orderedIssueNumbers(commits)) {
    state.landed.add(n);
    await closeLandedTicket({ gh, state, out, errOut, head, commits, hostBranch, viaParam, rebaseFrom, n });
  }
  persistDeepRequired({ root, state, minTickets: deepMinTickets, errOut });
}

function persistDeepRequired({ root, state, minTickets, errOut }) {
  if (state.landed.size < minTickets) return;
  try {
    writeDeepRequired(root, {
      requiredAt: new Date().toISOString(),
      landed: state.landed.size,
      minTickets,
      pending: [],
      source: "ticket close",
    });
  } catch (e) {
    errOut.write(`AFK queue: persisting the deepRequired marker failed (${e?.message ?? e}) — the boundary re-derives the deep requirement from the landed count, but a crash mid-test would not re-run the deep test.\n`);
  }
}

function phaseFacts(p) {
  if (!p) return null;
  const rec = p.record;
  return {
    verdict: rec?.verdict ?? null,
    durationSecs: Number.isFinite(rec?.durationSecs) ? rec.durationSecs : null,
    refusal: p.refusal ? (p.stopReason ?? p.refusal?.detail ?? "refused") : null,
  };
}

function phaseVerdictText(p) {
  if (!p) return "not reached — the night stopped before it ran";
  if (p.crashed) return `crashed — ${p.crashed}`;
  if (p.refusal) return `${p.verdict ?? "refused"} — ${p.refusal}`;
  return `${p.verdict ?? "unknown"}${Number.isFinite(p.durationSecs) ? ` in ${p.durationSecs}s` : ""}`;
}

function candidateDeclaredText(declared) {
  if (!declared) return "";
  const tests = declared.tests.length ? `, tests: ${declared.tests.join(", ")}` : "";
  return ` — the entry red is noted, not a stop (steps: ${declared.steps.join(", ") || "none"}${tests}); landings are refused only when that set grows`;
}

function candidatePhaseText(c) {
  if (!c) return "not reached — the night stopped before it ran";
  if (c.crashed) return `crashed — ${c.crashed}`;
  if (c.skipped) return `skipped — ${c.skipped}`;
  const verdicts = `container ${c.verdicts?.container ?? "unknown"} · host ${c.verdicts?.host ?? "not-run"}`;
  if (c.refusal) return `${verdicts} — ${c.refusal}`;
  const durations = c.durations ? ` in ${c.durations.containerSecs}s+${c.durations.hostSecs}s` : "";
  return `${verdicts}${durations} — diagnostic${candidateDeclaredText(c.declaredRed)}`;
}

function p2PhaseText(night) {
  const s = night.sessions;
  const bits = [`${s.ticket} ticket session${s.ticket === 1 ? "" : "s"} started`];
  if (s.absorb > 0) bits.push(`${s.absorb} absorb session${s.absorb === 1 ? "" : "s"}`);
  if (s.repair > 0) bits.push(`${s.repair} repair session${s.repair === 1 ? "" : "s"}`);
  if (night.p2Stop) bits.push(`further tickets ${night.p2Stop}`);
  return bits.join(" · ");
}

function boundaryPhaseText(night, strandCount, refusalKind) {
  const bits = [];
  if (night.landings.length === 0) bits.push("no landing");
  else {
    const vias = [...new Set(night.landings.map((l) => l.via))].join(", ");
    bits.push(`${night.landings.length} landing${night.landings.length === 1 ? "" : "s"} (${vias})`);
  }
  if (strandCount > 0) bits.push(`${strandCount} commit(s) stayed on ${STAGING_BRANCH} — the boundary refused (${refusalKind}); the next invocation inherits the strand`);
  return bits.join(" · ");
}

function landedRows(landings) {
  const rows = [];
  for (const l of landings) {
    for (const c of l.commits) {
      const m = /^#(\d+):/.exec(c.subject);
      if (m) rows.push({ n: Number(m[1]), short: c.short, subject: c.subject, via: l.via });
    }
  }
  return rows;
}

function collectWaivers(probeRecord, candidateRecord) {
  const rows = [];
  const seen = new Set();
  for (const rec of [probeRecord, candidateRecord]) {
    for (const w of rec?.waivers?.consumed ?? []) {
      const key = `${w.step}|${w.ticket}|${w.expiry}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push(w);
    }
  }
  return rows;
}

function probeRepairText(night) {
  const r = night.probeRepair;
  if (!r) return "";
  const declared = night.declaredRed
    ? `; the repair did not turn the container green, so the night continued on a DECLARED RED container (steps: ${night.declaredRed.steps.join(", ") || "none"}${night.declaredRed.tests.length ? `, tests: ${night.declaredRed.tests.join(", ")}` : ""}) — every landing that adds a failure beyond that set was refused`
    : "";
  return ` — after a probe-red repair (first verdict ${r.firstVerdict}: ${r.firstFailure}; repair issue #${r.issueNumber}, the re-probe on the repaired tree is the verdict above${declared})`;
}

function reportDeadline(night) {
  return night.deadlineMinutes > 0
    ? `deadline: ${night.deadlineMinutes} min (AFK_MAX_MINUTES)`
    : "deadline: none (AFK_MAX_MINUTES=0 — the budget is disabled)";
}

function reportFloor(night) {
  if (!night.floor) return ["floor: not computed — the night stopped before the phases that measure it"];
  return [`floor: ${night.floor.secs}s = ${night.floor.arithmetic}`, `whole-tree measurement: ${night.floor.measurement}`];
}

function reportPhaseLines(night, strandCount, refusalKind) {
  return [
    `- P0 host baseline: ${phaseVerdictText(night.baseline)}`,
    `- P1 container probe: ${phaseVerdictText(night.probe)}${probeRepairText(night)}`,
    `- landing candidate (diagnostic): ${candidatePhaseText(night.candidate)}`,
    `- P2 sessions: ${p2PhaseText(night)}`,
    `- P3/P4 boundary: ${boundaryPhaseText(night, strandCount, refusalKind)}`,
  ];
}

function reportLandingRows(landings) {
  const rows = landedRows(landings);
  if (rows.length === 0) return ["none"];
  return rows.map((r) => `- #${r.n} \`${r.short}\` ${r.subject}${r.via && r.via !== "ff" ? ` — landed via ${r.via}` : ""}`);
}

function reportDifferential(probeRecord) {
  const diff = probeRecord?.differential ?? null;
  if (diff === null) return ["not captured — the container probe never ran"];
  if (diff.length === 0) return ["none — every step the executor ran matched across the two runtimes"];
  return [
    "| step | host | container | reading |",
    "|---|---|---|---|",
    ...diff.map((d) => `| ${d.step} | ${d.host} | ${d.container} | ${d.bucket} |`),
  ];
}

function reportWaiverLines(probeRecord, candidateRecord) {
  const waivers = collectWaivers(probeRecord, candidateRecord);
  if (waivers.length === 0) return ["none"];
  return waivers.map((w) => `- \`${w.step}\` (${w.outcome}) — ${w.reason} (#${w.ticket}, expires ${w.expiry})`);
}

function reportStopLines({ summary, strandCount, stopReason }) {
  const stranded = strandCount > 0 ? ` · ${strandCount} commit(s) stranded on ${STAGING_BRANCH}` : "";
  return [
    `${summary.landed} landed · ${summary.skipped} skipped · ${summary.absorbed} absorbed · ${summary.failed} failed${stranded}`,
    `stop: ${stopReason}`,
  ];
}

function nightReport({ night, stopReason, summary, strandCount, refusalKind, now, root }) {
  return [
    "# AFK night report",
    "",
    `started: ${night.startedAt} · ended: ${new Date(now()).toISOString()}`,
    reportDeadline(night),
    ...reportFloor(night),
    "",
    "## Phases",
    "",
    ...reportPhaseLines(night, strandCount, refusalKind),
    "",
    "## Tickets landed",
    "",
    ...reportLandingRows(night.landings),
    "",
    ...watchdogReportSection(night),
    "## Differential — host@host-macos vs container@container-linux, per step",
    "",
    ...reportDifferential(night.probeRecord),
    "",
    "## Waivers applied",
    "",
    ...reportWaiverLines(night.probeRecord, night.candidateRecord),
    "",
    "## Parked tickets",
    "",
    ...parkedReportLines({ root, tonight: night.parkedTonight }),
    "",
    "## Stop",
    "",
    ...reportStopLines({ summary, strandCount, stopReason }),
    "",
  ].join("\n");
}

function writeNightReport({ root, night, stopReason, summary, strandCount, refusalKind, now, errOut }) {
  try {
    mkdirSync(join(root, ".sandcastle", "outbox"), { recursive: true });
    writeFileSync(join(root, ".sandcastle", "outbox", NIGHT_REPORT), nightReport({ night, stopReason, summary, strandCount, refusalKind, now, root }));
  } catch (e) {
    errOut.write(`AFK queue: writing the night report failed (${e?.message ?? e}) — the summary line and the phase records remain.\n`);
  }
}

async function strandedBugPiece({ gh, root, state, errOut, count }) {
  const filed = await fileOrUpdateMergeBlockedBug({
    gh,
    root,
    kind: state.lastRefusal?.kind ?? "unknown",
    detail: state.lastRefusal?.detail ?? "(no refusal captured this invocation — the strand predates it)",
    rejected: state.lastRefusal?.rejected ?? null,
    watchdog: state.lastRefusal?.watchdog ?? state.lastWatchdog,
    repairFailures: state.repairFailures,
    errOut,
  }).catch((e) => {
    errOut.write(`AFK queue: filing the merge-blocked bug failed — ${e?.message ?? e}; the refusal record and the guide remain the floor; filing retries on the next invocation while the commits stay stranded.\n`);
    return null;
  });
  return ` · stranded ${count} · bug ${filed?.number ? `#${filed.number} ${filed.status}` : "blocked"}`;
}

async function sweepExitBugs({ gh, root, errOut }) {
  try {
    await sweepMergeBlockedBugs({ gh, root, errOut });
  } catch (e) {
    errOut.write(`AFK queue: the exit merge-blocked sweep failed (${e?.message ?? e}) — it retries at the next startup.\n`);
  }
}

async function exitFunnel({ stopReason, exitCode, stopKind = null, gh, root, state, summary, out, errOut, night, now }) {
  const st = stagingAhead(root);
  const stranded = Boolean(st.exists && st.count > 0);
  const piece = stranded ? await strandedBugPiece({ gh, root, state, errOut, count: st.count }) : "";
  await sweepExitBugs({ gh, root, errOut });
  writeNightReport({ root, night, stopReason, summary, strandCount: stranded ? st.count : 0, refusalKind: state.lastRefusal?.kind ?? null, now, errOut });
  out.write(summaryLine(summary, stopReason, piece, stopKind ? phasesPiece(night) : "") + "\n");
  return { exitCode: await runEpilogue({ gh, root, refusal: stranded ? state.lastRefusal : null, exitCode, out, errOut }), summary, stopReason };
}

function clearOutboxFor(action, outboxDir) {
  if (action.mode === "ticket") rmSync(join(outboxDir, OUTBOX_FILE(action.pick.issue.number)), { force: true });
}

function postNoteFor({ action, ghFn, outboxDir, errOut }) {
  return action.mode === "ticket" ? () => postAgentNote({ gh: ghFn, outboxDir, number: action.pick.issue.number, errOut }) : null;
}

function boundaryViaFor(mode) {
  return mode === "absorb" ? "absorb" : null;
}

function boundaryAfterSession(syncArgs) {
  return endOfRunSync({ ...syncArgs, deleteOnSuccess: true });
}

function sessionLogPath(root) {
  return join(root, ".sandcastle", "logs", `${STAGING_BRANCH.replace(/[/\\:*?"<>|]/g, "-")}.log`);
}

async function runSession({ run, agent, sandbox, maxIterations, env, prompt, hooks, root = null, onEvent = null }) {
  let runResult = null;
  let rejected = null;
  const watch = streamWatch();
  const provider = watchdogSandbox({ provider: sandbox, watch });
  const logging =
    root && onEvent
      ? {
          type: "file",
          path: sessionLogPath(root),
          onAgentStreamEvent: (event) => {
            watch.event(event);
            onEvent(event);
          },
        }
      : null;
  try {
    runResult = await run({
      agent,
      sandbox: provider,
      maxIterations,
      branchStrategy: { type: "branch", branch: STAGING_BRANCH },
      env,
      prompt,
      hooks,
      ...(logging ? { logging } : {}),
    });
  } catch (err) {
    rejected = err;
  }
  return { runResult, rejected, watch };
}

async function runAction({ action, state, summary, turn, floor = null, now = () => Date.now() }) {
  const { root, syncArgs, errOut, out, outboxDir, night } = turn;
  if (action.mode === "resync") {
    const sync = await boundaryAfterSession(syncArgs);
    return await applySyncOutcome({ sync, mode: "resync", state, summary, errOut, turn });
  }
  night.sessions[action.mode] = (night.sessions[action.mode] ?? 0) + 1;
  captureTicketBases(state, action.mode, root);
  const prompt = composePrompt({
    mode: action.mode,
    pick: action.pick,
    repairBugNumber: state.repairBugNumber,
    lastRefusal: state.lastRefusal,
    lastRejection: state.lastRejection,
    recent: strandedCommitsSinceLastBoundary(root),
    template: turn.promptTemplate, reviewBase: state.reviewBase,
  });
  const lastCall = { name: null, args: null };
  const attempts = [];
  const ledger = newReviewLedger();
  const startTip = gitOut(["rev-parse", "--verify", "--quiet", STAGING_BRANCH], root);
  const { runResult, rejected, watch } = await runSession({
    run: turn.run,
    agent: turn.agent,
    sandbox: turn.sandbox,
    maxIterations: turn.maxIterations,
    env: turn.env,
    prompt,
    hooks: turn.hooks,
    root,
    onEvent: (event) => recordStreamEvent({ lastCall, attempts, ledger, event }),
  });
  out.write(`${setupStatusLine(outboxDir)}\n`);
  const ticket = action.mode === "ticket" ? (action.pick?.issue?.number ?? null) : null;
  const watchdog = rejected ? captureWatchdog({ watch, rejected, now, floor, ticket, mode: action.mode, root, outboxDir, state, night, errOut }) : null;
  const denial = await humanOnlyDenialFor({ agent: turn.agent, root, runResult, rejected, attempts });
  const guard = await guardRun({
    rejected,
    runResult,
    mode: action.mode,
    ticket,
    denial,
    watchdog,
    reviewed: reviewInvoked(ledger), observed: streamObserved(ledger),
    postNote: postNoteFor({ action, ghFn: turn.ghFn, outboxDir, errOut }),
    agent: turn.agent,
    root,
    state,
    summary,
    errOut,
  });
  if (guard.next === "failed") {
    recordRejection({ state, action, detail: guard.detail, sessionRetries: turn.sessionRetries, tool: lastCall });
    return await failedSessionOutcome({
      action,
      state,
      summary,
      syncArgs,
      errOut,
      stopReason: guard.stopReason,
      detail: guard.detail,
      startTip, kind: guard.kind, watchdog,
      sessionRetries: turn.sessionRetries,
      retryBackoffMs: turn.retryBackoffMs,
      sleep: turn.sleep, turn,
    });
  }
  if (guard.next === "continue" || guard.next === "stop") return guard;
  state.boundaryVia = boundaryViaFor(action.mode);
  const sync = await boundaryAfterSession(syncArgs);
  const parked = await parkedOutcome({ sync, ticket, turn, startTip, state, summary, file: fileOrUpdateMergeBlockedBug });
  if (parked) return parked;
  return await applySyncOutcome({ sync, mode: action.mode, state, summary, errOut, turn });
}

export function defaultBaselineGate(env = process.env) {
  const n = Number.parseInt(env?.AFK_TEST_TIMEOUT_SECS ?? "", 10);
  return {
    argv: ["npm", "run", "verify", "--", "--all", "--strict"],
    timeoutSecs: Number.isFinite(n) && n > 0 ? n : BASELINE_BOUND_FALLBACK_SECS,
    targetSecs: BASELINE_TARGET_SECS,
  };
}

function baselineLineState() {
  return { census: {}, headers: new Set(), reds: [], failures: [], current: null, contractFailed: false };
}

function applyBaselineHeader(st, header) {
  st.current = header[1];
  st.headers.add(st.current);
  if (!st.census[st.current]) st.census[st.current] = { outcome: "not-run", install: null };
}

function applyBaselineVerdict(st, match) {
  const mark = match[1].toLowerCase();
  const name = match[2];
  const reason = match[3] ?? "";
  if (st.current !== null && name === st.current) {
    const gap = CANNOT_RUN_LINE.exec(reason);
    st.census[name] = gap ? { outcome: "capability", install: gap[1].trim() } : { outcome: mark, install: null };
    return;
  }
  if (mark === "fail" && !CANNOT_RUN_LINE.test(reason)) {
    st.reds.push(name);
    st.failures.push({ name, reason: reason.trim() });
  }
}

export function parseBaselineOutput(output) {
  const st = baselineLineState();
  for (const raw of String(output ?? "").split("\n")) {
    const header = BASELINE_STEP_HEADER.exec(raw);
    if (header) {
      applyBaselineHeader(st, header);
      continue;
    }
    const verdict = BASELINE_VERDICT_LINE.exec(raw);
    if (verdict) {
      applyBaselineVerdict(st, verdict);
      continue;
    }
    const contract = BASELINE_CONTRACT_LINE.exec(raw);
    if (contract && contract[1] === "FAIL") st.contractFailed = true;
  }
  const { census, headers, reds, failures, contractFailed } = st;
  return { census, failing: reds.find((name) => !headers.has(name)) ?? null, contractFailed, failures };
}

function capabilityActor(step) {
  return step === CONTAINER_CANARY_STEP ? "container" : "host";
}

function greenClassification(parsed) {
  return { verdict: "green", kind: null, step: null, domain: null, install: null, actor: "host", note: null, parsed };
}

function capabilityClassification(parsed, gap) {
  const step = Object.keys(parsed.census).find((k) => parsed.census[k].outcome === "capability") ?? null;
  return { verdict: "red-capability", kind: "capability", step, domain: null, install: gap, actor: capabilityActor(step), note: null, parsed };
}

function unknownClassification({ status, timedOut, error, parsed }) {
  return { verdict: "unknown", kind: "unknown", step: null, domain: null, install: null, actor: "host", note: timedOut ? "killed at the bound" : error ?? `exit ${status}`, parsed };
}

function suiteClassification(parsed) {
  return { verdict: "red-suite", kind: "suite", step: null, domain: parsed.failing ?? (parsed.contractFailed ? "contract group" : null), install: null, actor: "host", note: null, parsed };
}

function classifyBaselineAttempt({ status, timedOut, error, output }) {
  const parsed = parseBaselineOutput(output);
  const gap = hostToolGap(output);
  if (status === 0) return greenClassification(parsed);
  if (gap) return capabilityClassification(parsed, gap);
  if (timedOut || error || status === -1) return unknownClassification({ status, timedOut, error, parsed });
  return suiteClassification(parsed);
}

function baselineLine({ sha, verdict, durationSecs, failing, note, retried }) {
  const head = `==> AFK baseline: ${String(sha).slice(0, 12)} · ${verdict} · ${durationSecs}s`;
  if (verdict === "green") return head;
  if (verdict === "red-capability") return `${head} · ${failing?.actor ?? "host"} · ${failing?.step ?? "a step"} cannot run here: ${failing?.install ?? "unparsed"}`;
  if (verdict === "red-suite") return `${head} · failed: ${failing?.domain ?? "suite"}`;
  return `${head} · no verdict${retried ? " after one retry" : ""}${note ? ` (${note})` : ""}`;
}

function writeRecordFile(path, rec) {
  mkdirSync(join(path, ".."), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(rec, null, 2)}\n`);
  renameSync(tmp, path);
}

function readOverrunRecord(path) {
  try {
    const rec = JSON.parse(readFileSync(path, "utf8"));
    if (rec && typeof rec === "object") {
      return { streak: Number.isFinite(rec.streak) ? rec.streak : 0, overruns: Array.isArray(rec.overruns) ? rec.overruns.slice(-2) : [] };
    }
  } catch {}
  return { streak: 0, overruns: [] };
}

function clearOverrunStreak(path) {
  const rec = readOverrunRecord(path);
  if (rec.streak > 0 || rec.overruns.length > 0) writeRecordFile(path, { streak: 0, overruns: [] });
}

function baselineOverrunBody(overruns) {
  return [
    `<!-- ${BASELINE_OVERRUN_TAG} -->`,
    "Two consecutive host baselines exceeded the 5-minute target. The target reports, never refuses — the nights proceeded; this issue asks for a decision: speed the baseline or raise the target (defaultBaselineGate in afk-run/src/afkqueue.mjs).",
    "",
    ...overruns.map((o) => `- ${o.ranAt} — ${String(o.sha ?? "").slice(0, 12)} — ${o.durationSecs}s (verdict ${o.verdict})`),
    "",
    "Each launch's full record lives in .sandcastle/host-baseline.json (machine-local).",
  ].join("\n");
}

async function handleBaselineOverrun({ path, gh, record, targetSecs, errOut }) {
  const rec = readOverrunRecord(path);
  rec.streak += 1;
  rec.overruns = [...rec.overruns, { ranAt: record.ranAt, sha: record.sha, durationSecs: record.durationSecs, verdict: record.verdict }].slice(-2);
  writeRecordFile(path, rec);
  errOut.write(`AFK queue: the host baseline took ${record.durationSecs}s — over the ${targetSecs}s target (streak ${rec.streak}); overruns are counted, never refused.\n`);
  if (rec.streak < 2) return;
  try {
    const raw = await gh(["issue", "list", "--state", "open", "--limit", "200", "--json", "number,body"]);
    const bugs = JSON.parse(raw);
    const existing = Array.isArray(bugs) ? bugs.find((b) => typeof b?.body === "string" && b.body.includes(BASELINE_OVERRUN_TAG)) : null;
    const body = baselineOverrunBody(rec.overruns);
    if (existing) {
      await gh(["issue", "comment", String(existing.number), "--body", body]);
      errOut.write(`AFK queue: added the latest overrun pair to the open issue #${existing.number}.\n`);
    } else {
      const created = await gh(["issue", "create", "--title", BASELINE_OVERRUN_TITLE, "--body", body, "--label", "ready-for-human"]);
      const number = Number(String(created).match(/issues\/(\d+)/)?.[1]);
      errOut.write(`AFK queue: filed the baseline-overrun issue ${Number.isFinite(number) ? `#${number}` : "(number unresolved)"} — two consecutive baselines over the 5-minute target.\n`);
    }
    writeRecordFile(path, { streak: 0, overruns: [] });
  } catch (e) {
    errOut.write(`AFK queue: the baseline-overrun issue could not be filed (${e?.message ?? e}) — the streak is kept and retries on the next over-target baseline.\n`);
  }
}

async function runBaselineAttempt({ root, gate, attempt, stamp, now }) {
  const log = join(".sandcastle", "logs", `baseline-${stamp}-a${attempt}.log`);
  const startedAt = new Date(now()).toISOString();
  const started = now();
  const r = await runBounded(root, gate.argv, gate.timeoutSecs, join(root, log), { ...process.env, CI: "true" });
  const durationSecs = Math.round((now() - started) / 1000);
  let output = "";
  try {
    output = readFileSync(join(root, log), "utf8");
  } catch {}
  return { log, startedAt, finishedAt: new Date(now()).toISOString(), durationSecs, status: r.status, timedOut: r.timedOut, error: r.error, output };
}

function misconfiguredBaselineVerdict(gate) {
  if (Array.isArray(gate?.argv) && gate.argv.length > 0 && gate.timeoutSecs > 0) return null;
  return { verdict: "red-suite", kind: "suite", step: null, domain: null, install: null, note: "misconfigured baseline gate", parsed: { census: {}, failing: null, contractFailed: false } };
}

async function runBaselineAttempts({ root, gate, now, errOut }) {
  const attempts = [];
  let last = null;
  const stamp = new Date(now()).toISOString().replace(/[:.]/g, "-");
  for (let attempt = 1; attempt <= 2; attempt++) {
    const a = await runBaselineAttempt({ root, gate, attempt, stamp, now });
    const cls = classifyBaselineAttempt(a);
    attempts.push({ verdict: cls.verdict, durationSecs: a.durationSecs, startedAt: a.startedAt, finishedAt: a.finishedAt, log: a.log });
    last = { ...cls, durationSecs: a.durationSecs };
    if (cls.verdict !== "unknown" || attempt === 2) break;
    errOut.write(`AFK queue: the host baseline could not produce a verdict (unknown: ${cls.note ?? "no cause named"}) — retrying once.\n`);
  }
  return { attempts, last };
}

function baselineFailing(last) {
  if (last.verdict === "green" || last.verdict === "unknown") return null;
  return { step: last.step ?? (last.verdict === "red-suite" ? "suite" : null), domain: last.domain, install: last.install, actor: last.actor ?? "host" };
}

function baselineRecord({ sha, targetSecs, now, attempts, last, overTarget, failing }) {
  return {
    ranAt: attempts[0]?.startedAt ?? new Date(now()).toISOString(),
    sha,
    verdict: last.verdict,
    durationSecs: last.durationSecs ?? 0,
    targetSecs,
    overTarget,
    attempts,
    failing,
    note: last.note ?? null,
    census: last.parsed?.census ?? {},
    logs: last.verdict === "green" ? [] : attempts.map((a) => a.log),
  };
}

function capabilityRefusalDetail(last, failing) {
  return `${last.actor === "container" ? "container · " : ""}${failing?.step ?? "a step"} cannot run here: ${last.install ?? "unparsed"}`;
}

function suiteRefusalDetail(last, failing) {
  return `failed: ${failing?.domain ?? "suite"}${last.note ? ` (${last.note})` : ""}`;
}

function noVerdictRefusalDetail(last, retried) {
  return `no verdict${retried ? " after one retry" : ""} (${last.note ?? "killed or timed out"})`;
}

function baselineRefusalDetail(last, failing, retried) {
  if (last.verdict === "red-capability") return capabilityRefusalDetail(last, failing);
  if (last.verdict === "red-suite") return suiteRefusalDetail(last, failing);
  return noVerdictRefusalDetail(last, retried);
}

function baselineRefusal({ last, failing, sha, attempts, retried }) {
  const detail = baselineRefusalDetail(last, failing, retried);
  return {
    refusal: {
      kind: last.kind,
      detail: `host baseline ${last.verdict} at ${sha.slice(0, 12)}: ${detail} — captured output: ${attempts.at(-1)?.log ?? "(none)"}; record: .sandcastle/${BASELINE_RECORD}`,
    },
    stopReason: `host baseline ${last.verdict}${last.verdict === "unknown" ? " — treated as red" : ""} — no ticket session starts until the repair path has run`,
  };
}

async function runHostBaseline({ root, gate, gh, now, errOut }) {
  const recordPath = join(root, ".sandcastle", BASELINE_RECORD);
  const overrunPath = join(root, ".sandcastle", BASELINE_OVERRUN_RECORD);
  mkdirSync(join(root, ".sandcastle", "logs"), { recursive: true });
  const sha = gitOut(["rev-parse", "HEAD"], root) ?? "unknown";
  const misconfigured = misconfiguredBaselineVerdict(gate);
  const { attempts, last } = misconfigured
    ? { attempts: [], last: misconfigured }
    : await runBaselineAttempts({ root, gate, now, errOut });
  const targetSecs = gate?.targetSecs ?? BASELINE_TARGET_SECS;
  const overTarget = attempts.length > 0 && last.durationSecs > targetSecs;
  if (!overTarget) clearOverrunStreak(overrunPath);
  const failing = baselineFailing(last);
  const retried = attempts.length > 1;
  const record = baselineRecord({ sha, targetSecs, now, attempts, last, overTarget, failing });
  writeRecordFile(recordPath, record);
  errOut.write(`${baselineLine({ sha, verdict: last.verdict, durationSecs: record.durationSecs, failing, note: last.note, retried })}\n`);
  if (overTarget) await handleBaselineOverrun({ path: overrunPath, gh, record, targetSecs, errOut });
  if (last.verdict === "green") {
    for (const a of attempts) rmSync(join(root, a.log), { force: true });
    return { refusal: null, record };
  }
  return { ...baselineRefusal({ last, failing, sha, attempts, retried }), record };
}

function failingStepNames(parsed) {
  return Object.entries(parsed?.census ?? {})
    .filter(([, v]) => v.outcome === "fail" || v.outcome === "capability")
    .map(([step]) => step);
}

function failingTestLines(tests) {
  return ["- failing tests:", ...tests.map((f) => `    - ${f.name}${f.reason ? ` — ${f.reason}` : ""}`)];
}

function baselineLogParse(root, log) {
  if (!log) return null;
  try {
    return parseBaselineOutput(readFileSync(join(root, log), "utf8"));
  } catch {
    return null;
  }
}

function mainRedEvidence(root, record) {
  const domain = record.failing?.domain ?? null;
  const lines = [`- failing domain: ${domain ?? (record.failing?.step ?? "the suite step")}`];
  const parsed = baselineLogParse(root, Array.isArray(record.logs) ? record.logs.at(-1) ?? null : null);
  const failingSteps = failingStepNames(parsed);
  if (failingSteps.length) lines.push(`- failing steps: ${failingSteps.join(", ")}`);
  const tests = parsed?.failures ?? [];
  if (tests.length) lines.push(...failingTestLines(tests));
  if (parsed?.contractFailed) lines.push("- the cross-domain contract group failed");
  lines.push("- install lines are filtered out as capability: a step that cannot run here is a host tool gap, never a suite failure to chase");
  return lines;
}

function mainRedTitle(record) {
  const domain = record.failing?.domain;
  return domain ? `AFK main is red — ${domain}` : "AFK main is red";
}

function mainRedIssueBody({ sha, record, evidence }) {
  return [
    `<!-- ${MAIN_RED_TAG} -->`,
    "The launch's host baseline is red: `main` failed the whole-tree gate (`CI=true npm run verify -- --all --strict`) before any ticket session, and the night refuses to write on a red tree. This issue is that repair's own ticket (#606): the launcher's one repair run works from the evidence below, commits `main-red: <what changed>` — never a `#<n>:` subject (closure derives from `#<n>:` prefixes, so a borrowed number would silently close a ticket the workaround only patched) — and lands only through the boundary's whole-tree gate, judged by the same run as anything else. No re-baseline runs tonight: the boundary's green run is the evidence, and the next night's baseline re-judges the tree. A repair that does not go green lands nothing — no publish — and this issue stays open carrying the refusal.",
    "",
    `- baseline: ${record.verdict} at ${String(sha).slice(0, 12)} (${record.durationSecs}s)`,
    ...evidence,
    `- captured output: ${Array.isArray(record.logs) ? record.logs.at(-1) ?? "(none)" : "(none)"} (machine-local)`,
    `- record: .sandcastle/${BASELINE_RECORD} (machine-local)`,
  ].join("\n");
}

function mainRedRefusalComment({ sync, baseline }) {
  const refused = sync.outcome === "refused";
  const head = refused
    ? `The main-red repair did not go green: the boundary refused (${sync.kind ?? "unknown"}) — nothing was published and main is untouched.`
    : "The main-red repair produced nothing: the session committed no repair, nothing was published, and main is untouched — the tree is still red.";
  return [
    head,
    "",
    `- baseline: ${baseline.refusal.detail}`,
    refused ? `- boundary refusal: ${sync.detail ?? sync.kind}` : null,
    "",
    "The repair lands only through the boundary's whole-tree gate; a repair that does not go green lands nothing. This issue stays open carrying the refusal (#606) — the next red-suite launch files its own repair issue and buys its own repair run.",
  ].filter((line) => line !== null).join("\n");
}

export function buildMainRedRepairPrompt({ issueNumber, evidence = [], recentCommits = [], hostBranch = "main" } = {}) {
  const n = issueNumber ?? "?";
  const log = recentCommits.length
    ? recentCommits.map((c) => `- ${c.short} ${c.subject}`).join("\n")
    : "- (none)";
  return [
    "## AFK main-red repair session (generated by the launcher — one repair run per invocation)",
    "",
    `\`${hostBranch}\` is red: the launch's host baseline failed the whole-tree gate (\`CI=true npm run verify -- --all --strict\`) before any ticket session, and the night refuses to write on a red tree. The launcher filed issue #${n} as this repair's own ticket. You get exactly one repair run this invocation: repair the tree so the whole-tree gate goes green, then end — the boundary re-runs the gate and lands on green; a repair that does not go green lands nothing.`,
    "",
    "**The baseline's failing evidence (install lines filtered out as capability):**",
    "",
    ...evidence,
    "",
    "The captured transcript is machine-local host state this worktree may not carry; the evidence above is what the baseline parsed from it.",
    "",
    "Your job:",
    "",
    "1. Reproduce the failures in this worktree (`npm test`, or the failing suites the evidence names) and fix them — the smallest change that turns the whole tree green.",
    `2. Commit on the staging branch with the subject \`main-red: <what changed>\` — NEVER a \`#<n>:\` subject: the boundary derives ticket closure from \`#<n>:\` prefixes, and a borrowed number would silently close a ticket this repair only patched.`,
    `3. End the session. The boundary's whole-tree gate re-judges the tree and lands on green; a repair that does not go green lands nothing, and the refusal is attached to issue #${n}.`,
    "",
    `These instructions override the session contract below where they conflict: commit subjects read \`main-red: <what changed>\`, never \`#<n>:\`; never comment on or close any issue — the launcher owns issue #${n} and posts the evidence; write your what-was-done note to \`/home/agent/outbox/${n}.md\` and the launcher posts it there; print no AFK▶/AFK⏸/AFK✘ markers — this session carries no ticket's banner.`,
    "",
    `**Recent afk/staging commits:**\n${log}`,
  ].join("\n");
}

async function fileDedicatedRepairIssue({ gh, errOut, what, title, body, label, evidenceLine }) {
  let created = null;
  try {
    created = await gh(["issue", "create", "--title", title, "--body", body, "--label", label]);
  } catch (e) {
    errOut.write(`AFK queue: the ${what} repair issue could not be filed (${e?.message ?? e}) — no repair session runs without its own issue; ${evidenceLine}.\n`);
    return NaN;
  }
  const number = Number(String(created).match(/issues\/(\d+)/)?.[1]);
  if (!Number.isFinite(number)) {
    errOut.write(`AFK queue: the ${what} repair issue's number could not be read back — no repair session runs without its own issue; ${evidenceLine}.\n`);
    return NaN;
  }
  return number;
}

async function runRepairSessionAndSync({ root, gh, turn, errOut, out, issueNumber, prompt, what }) {
  const { outboxDir } = turn;
  rmSync(join(outboxDir, OUTBOX_FILE(issueNumber)), { force: true });
  clearSetupStatus(outboxDir);
  const { runResult, rejected } = await runSession({
    run: turn.run,
    agent: turn.agent,
    sandbox: turn.sandbox,
    maxIterations: turn.maxIterations,
    env: turn.env,
    prompt,
    hooks: turn.hooks,
  });
  out.write(`${setupStatusLine(outboxDir)}\n`);
  await postAgentNote({ gh, outboxDir, number: issueNumber, errOut });
  const turnError = rejected ? null : await finalTurnError(turn.agent, root, runResult);
  if (rejected || turnError) {
    errOut.write(`AFK queue: the ${what} repair session ${rejected ? "was rejected" : `errored in its final turn (${turnError})`} — the boundary still judges what it committed.\n`);
  }
  return await endOfRunSync({ ...turn.syncArgs, deleteOnSuccess: true });
}

function landedMainRedRepair({ sync, summary, state, errOut, issueNumber }) {
  if ((sync.commits ?? 1) > 0) summary.landed++;
  state.pendingAbsorb = false;
  state.lastRefusal = null;
  errOut.write(`AFK queue: the main-red repair landed via the boundary — the whole-tree gate's green run is tonight's evidence; the night proceeds (no re-baseline).\n`);
  return { ok: true, issueNumber };
}

async function refusedMainRedRepair({ gh, errOut, issueNumber, sync, summary, state, baseline }) {
  summary.failed++;
  if (sync.outcome === "refused") state.lastRefusal = { kind: sync.kind ?? "unknown", detail: sync.detail ?? sync.kind };
  try {
    await gh(["issue", "comment", String(issueNumber), "--body", mainRedRefusalComment({ sync, baseline })]);
  } catch (e) {
    errOut.write(`AFK queue: posting the main-red refusal to issue #${issueNumber} failed (${e?.message ?? e}) — the refusal record and the baseline log remain the evidence.\n`);
  }
  return {
    ok: false,
    issueNumber,
    stopReason: sync.outcome === "refused"
      ? `main-red repair refused (${sync.kind ?? "unknown"}) — nothing published; the refusal is on issue #${issueNumber}`
      : "main-red repair produced nothing — the tree is still red; the evidence is on the repair issue",
  };
}

async function runMainRedRepair({ root, gh, turn, baseline, state, summary, errOut, out }) {
  const record = baseline.record;
  const evidence = mainRedEvidence(root, record);
  const issueNumber = await fileDedicatedRepairIssue({
    gh,
    errOut,
    what: "main-red",
    title: mainRedTitle(record),
    body: mainRedIssueBody({ sha: record.sha, record, evidence }),
    label: MAIN_RED_LABEL,
    evidenceLine: "the baseline record and captured log remain the evidence",
  });
  if (!Number.isFinite(issueNumber)) return { ok: false, stopReason: baseline.stopReason };
  errOut.write(`AFK queue: main is red (red-suite) — filed repair issue #${issueNumber} and buying the invocation's one repair run; the boundary's green run is tonight's evidence, no re-baseline runs.\n`);
  state.tried.add(issueNumber);
  const prompt = `${buildMainRedRepairPrompt({ issueNumber, evidence, recentCommits: strandedCommitsSinceLastBoundary(root) })}\n\n${turn.promptTemplate}`;
  const sync = await runRepairSessionAndSync({ root, gh, turn, errOut, out, issueNumber, prompt, what: "main-red" });
  if (sync.outcome === "synced") return landedMainRedRepair({ sync, summary, state, errOut, issueNumber });
  return await refusedMainRedRepair({ gh, errOut, issueNumber, sync, summary, state, baseline });
}

function probeRedFailingSteps(record) {
  return (record?.failing ?? []).map((f) => f.step);
}

function probeRedTests(root, record) {
  const log = Array.isArray(record?.logs) ? record.logs.at(-1) ?? null : null;
  if (!log) return [];
  try {
    return parseBaselineOutput(readFileSync(join(root, log), "utf8")).failures ?? [];
  } catch {
    return [];
  }
}

function probeRedEvidence(root, record) {
  const steps = probeRedFailingSteps(record);
  const lines = [`- failing steps: ${steps.join(", ") || "suite"}`];
  for (const d of (record?.differential ?? []).filter((x) => steps.includes(x.step))) {
    lines.push(`- differential: \`${d.step}\` ran ${d.host} on the host and ${d.container} in the container — ${d.bucket}`);
  }
  const tests = probeRedTests(root, record);
  if (tests.length) {
    lines.push("- failing tests:");
    for (const f of tests) lines.push(`    - ${f.name}${f.reason ? ` — ${f.reason}` : ""}`);
  }
  lines.push("- install lines are filtered out as capability: a step the container cannot run is an image gap, never a suite failure to chase in the tree");
  return lines;
}

function probeRedTitle(record) {
  const step = probeRedFailingSteps(record)[0];
  return step ? `AFK container probe is red — ${step}` : "AFK container probe is red";
}

function probeRedIssueBody({ sha, record, evidence }) {
  const baseline = record.baseline;
  return [
    `<!-- ${PROBE_RED_TAG} -->`,
    "The launch's container probe is red: the same tree passed the host baseline green moments earlier, so this is the container's own verdict about the tree. Every invocation after this one re-probes before its first session, so a tree that stays red keeps stopping every night until it is fixed. This issue is that repair's own ticket (#627): the launcher's one probe-red repair run works from the evidence below, commits `probe-red: <what changed>` — never a `#<n>:` subject (closure derives from `#<n>:` prefixes, so a borrowed number would silently close a ticket the repair only patched) — and lands only through the boundary's whole-tree gate, judged by the same run as anything else. A green landing is followed by one more probe of the repaired tree, because the container verdict is the claim the repair exists for. A repair that does not go green lands nothing, and this issue stays open carrying the refusal.",
    "",
    `- probe: ${record.verdict} at ${String(sha).slice(0, 12)} (${record.durationSecs}s, bound ${record.boundSecs}s)`,
    `- host baseline: ${baseline?.verdict ?? "unknown"}${Number.isFinite(baseline?.durationSecs) ? ` (${baseline.durationSecs}s)` : ""} — the container-only failure is a flake or a container-visible defect, not a tree only the host sees`,
    ...evidence,
    `- captured output: ${Array.isArray(record.logs) ? record.logs.at(-1) ?? "(none)" : "(none)"} (machine-local)`,
    `- record: .sandcastle/${PROBE_RECORD} (machine-local)`,
    `- artifact: .sandcastle/outbox/${PROBE_ARTIFACT}`,
  ].join("\n");
}

function probeRedRefusalComment({ sync, probe }) {
  const refused = sync.outcome === "refused";
  const head = refused
    ? `The probe-red repair did not go green: the boundary refused (${sync.kind ?? "unknown"}) — nothing was published and main is untouched.`
    : "The probe-red repair produced nothing: the session committed no repair, nothing was published, and main is untouched — the container is still unchecked.";
  return [
    head,
    "",
    `- probe: ${probe.refusal.detail}`,
    refused ? `- boundary refusal: ${sync.detail ?? sync.kind}` : null,
    "",
    "The repair lands only through the boundary's whole-tree gate; a repair that does not go green lands nothing. This issue stays open carrying the refusal (#627) — the next red probe files its own repair issue and buys its own repair run.",
  ].filter((line) => line !== null).join("\n");
}

export function buildProbeRedRepairPrompt({ issueNumber, evidence = [], recentCommits = [] } = {}) {
  const n = issueNumber ?? "?";
  const log = recentCommits.length
    ? recentCommits.map((c) => `- ${c.short} ${c.subject}`).join("\n")
    : "- (none)";
  return [
    "## AFK probe-red repair session (generated by the launcher — one repair run per invocation)",
    "",
    `The launch's container probe is red on the tree it was about to work: the same tree passed the host baseline green, so the failure is the container's own verdict on this tree — a flake in a test, or something only the container's runtime shows. The launcher filed issue #${n} as this repair's own ticket. You get exactly one repair run this invocation: make the failing steps green, then end — the boundary re-runs the whole-tree gate and lands on green, and the container probe then runs once more on the repaired tree. A repair that does not go green lands nothing.`,
    "",
    "**The container probe's failing evidence (install lines filtered out as capability):**",
    "",
    ...evidence,
    "",
    "The captured transcript is machine-local host state this worktree may not carry; the evidence above is what the probe parsed from it.",
    "",
    "Your job:",
    "",
    "1. Reproduce the failing steps on this host (`npm test`, or the failing suites the evidence names). A test that passes here but fails in the container is the usual shape: a wall-clock assumption, a path that only exists on one platform, an ordering the host happens to give you. Fix the cause, not the symptom — a retry or a skip that hides the flake is not a repair.",
    `2. Commit on the staging branch with the subject \`probe-red: <what changed>\` — NEVER a \`#<n>:\` subject: the boundary derives ticket closure from \`#<n>:\` prefixes, and a borrowed number would silently close a ticket this repair only patched.`,
    `3. End the session. The boundary's whole-tree gate re-judges the tree and lands on green; a repair that does not go green lands nothing, and the refusal is attached to issue #${n}.`,
    "",
    `These instructions override the session contract below where they conflict: commit subjects read \`probe-red: <what changed>\`, never \`#<n>:\`; never comment on or close any issue — the launcher owns issue #${n} and posts the evidence; write your what-was-done note to \`/home/agent/outbox/${n}.md\` and the launcher posts it there; print no AFK▶/AFK⏸/AFK✘ markers — this session carries no ticket's banner.`,
    "",
    `**Recent afk/staging commits:**\n${log}`,
  ].join("\n");
}

function landedProbeRedRepair({ sync, summary, state, issueNumber }) {
  if ((sync.commits ?? 1) > 0) summary.landed++;
  state.pendingAbsorb = false;
  state.lastRefusal = null;
  return { ok: true, issueNumber };
}

async function refusedProbeRedRepair({ gh, errOut, issueNumber, sync, summary, probe }) {
  summary.failed++;
  try {
    await gh(["issue", "comment", String(issueNumber), "--body", probeRedRefusalComment({ sync, probe })]);
  } catch (e) {
    errOut.write(`AFK queue: posting the probe-red refusal to issue #${issueNumber} failed (${e?.message ?? e}) — the probe record and its captured output remain the evidence.\n`);
  }
  return {
    ok: false,
    issueNumber,
    stopReason: sync.outcome === "refused"
      ? `probe-red repair refused (${sync.kind ?? "unknown"}) — nothing published; the refusal is on issue #${issueNumber}`
      : `probe-red repair produced nothing — the container is still red; the evidence is on issue #${issueNumber}`,
  };
}

async function runProbeRedRepair({ root, gh, turn, state, summary, errOut, out, probe }) {
  const record = probe.record;
  const evidence = probeRedEvidence(root, record);
  const issueNumber = await fileDedicatedRepairIssue({
    gh,
    errOut,
    what: "probe-red",
    title: probeRedTitle(record),
    body: probeRedIssueBody({ sha: record.sha, record, evidence }),
    label: PROBE_RED_LABEL,
    evidenceLine: `the probe record and its captured output remain the evidence (.sandcastle/${PROBE_RECORD}, .sandcastle/outbox/${PROBE_ARTIFACT})`,
  });
  if (!Number.isFinite(issueNumber)) return { ok: false, stopReason: probe.stopReason };
  errOut.write(`AFK queue: the container probe is red (${probeRedFailingSteps(record).join(", ") || "suite"}) — filed repair issue #${issueNumber} and buying the invocation's one probe-red repair run; the container is re-probed once the repair lands.\n`);
  if (record?.verdict === "red") state.tried.add(issueNumber);
  const prompt = `${buildProbeRedRepairPrompt({ issueNumber, evidence, recentCommits: strandedCommitsSinceLastBoundary(root) })}\n\n${turn.promptTemplate}`;
  const sync = await runRepairSessionAndSync({ root, gh, turn, errOut, out, issueNumber, prompt, what: "probe-red" });
  if (sync.outcome === "synced") return landedProbeRedRepair({ sync, summary, state, issueNumber });
  return await refusedProbeRedRepair({ gh, errOut, issueNumber, sync, summary, probe });
}

const DECLARED_RED_FILE = "known-container-red.json";

function containerFailingSet(root, record) {
  const steps = new Set((record?.failing ?? []).filter((f) => f.outcome === "fail" || f.outcome === "capability").map((f) => f.step));
  const tests = new Set(probeRedTests(root, record).map((t) => t.name));
  return { steps, tests };
}

function declaredRedBaseline(root, record) {
  const base = containerFailingSet(root, record);
  return {
    version: 1,
    sha: record?.sha ?? null,
    verdict: record?.verdict ?? null,
    steps: [...base.steps].sort(),
    tests: [...base.tests].sort(),
    at: record?.ranAt ?? null,
  };
}

function writeDeclaredRed(root, baseline, { issueNumber, firstFailure, source = "container probe" }) {
  const path = join(root, ".sandcastle", DECLARED_RED_FILE);
  mkdirSync(dirname(path), { recursive: true });
  writeRecordFile(path, {
    ...baseline,
    issueNumber,
    firstFailure,
    source,
    decision: "declare and continue: the night keeps working, and a landing is refused if the container's failing set grows beyond this one",
  });
  return path;
}

function declaredRedCheck({ root, gate, createSandbox, sandbox, hooks, now, errOut, outboxDir, baseline }) {
  const declared = { steps: new Set(baseline.steps), tests: new Set(baseline.tests) };
  return async ({ commit }) => {
    if (!commit) return { grown: ["the landing candidate had no commit for the container check (fail closed)"] };
    let res = null;
    try {
      res = await runContainerProbe({ root, sandbox, hooks, gate, createSandbox, baseline: null, now, errOut, outboxDir, baseSha: commit, checkOnly: true });
    } catch (e) {
      return { grown: [`the container check could not run (${e?.message ?? e}) — a check that cannot say "not worse" cannot authorize a landing`] };
    }
    const record = res?.record;
    if (!record) return { grown: ["the container check produced no record (fail closed)"] };
    if (!["green", "green-modulo-waivers", "red"].includes(record.verdict)) {
      return { grown: [`the container check produced no verdict (${record.verdict}) — an unanswered check is not "not worse"`] };
    }
    const nowS = containerFailingSet(root, record);
    const unchecked = [...declared.steps].filter((s) => !(s in (record.census ?? {})));
    const grown = [
      ...unchecked.map((s) => `the step ${s} was red at launch and did not run in this check — an unchecked step is not a fixed one`),
      ...[...nowS.steps].filter((s) => !declared.steps.has(s)).map((s) => `the step ${s} fails now and did not at launch`),
      ...[...nowS.tests].filter((t) => !declared.tests.has(t)).map((t) => `the test ${t} fails now and did not at launch`),
    ];
    return { grown, record };
  };
}

function probeRedSummary(record) {
  const steps = probeRedFailingSteps(record);
  return steps.length ? steps.join(", ") : "suite";
}

function probeRepairable(probe, state) {
  const record = probe?.record;
  if (state.probeRepairUsed) return false;
  if (record?.verdict !== "red") return false;
  return (record.failing ?? []).some((f) => f.outcome === "fail");
}

export function defaultProbeGate(env = process.env) {
  const n = Number.parseInt(env?.AFK_PROBE_TIMEOUT_SECS ?? "", 10);
  return {
    argv: ["npm", "run", "verify", "--", "--all", "--strict"],
    timeoutSecs: Number.isFinite(n) && n > 0 ? n : PROBE_BOUND_FALLBACK_SECS,
  };
}

async function defaultProbeSandbox(opts) {
  const mod = await import("@ai-hero/sandcastle");
  return mod.createSandbox(opts);
}

function waiverToday(nowMs) {
  return new Date(typeof nowMs === "number" ? nowMs : Date.now()).toISOString().slice(0, 10);
}

function waiverFile(text) {
  let file;
  try {
    file = JSON.parse(String(text));
  } catch {
    return { error: "the waiver file is not valid JSON" };
  }
  return Array.isArray(file?.waivers) ? { entries: file.waivers } : { error: "the waiver file has no waivers[] array" };
}

function waiverRefusal(index, step, why) {
  return { index, step: typeof step === "string" && step ? step : null, why };
}

function waiverEntryEmpty(w, field) {
  return w?.[field] === undefined || w?.[field] === null || w?.[field] === "";
}

function waiverFromEntry(w, i, today) {
  const missing = ["step", "reason", "ticket", "expiry"].filter((f) => waiverEntryEmpty(w, f));
  if (missing.length > 0) return { refusal: waiverRefusal(i, w?.step, `missing ${missing.join(", ")}`) };
  if (!Number.isInteger(w.ticket) || w.ticket <= 0) return { refusal: waiverRefusal(i, w.step, `ticket ${JSON.stringify(w.ticket)} is not a positive integer`) };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(w.expiry)) return { refusal: waiverRefusal(i, w.step, `expiry ${JSON.stringify(w.expiry)} is not a YYYY-MM-DD date`) };
  if (w.expiry < today) return { refusal: waiverRefusal(i, w.step, `expired ${w.expiry} (today ${today})`) };
  return { waiver: { index: i, step: String(w.step), reason: String(w.reason), ticket: w.ticket, expiry: w.expiry } };
}

export function parseWaivers(text, { nowMs } = {}) {
  const today = waiverToday(nowMs);
  const file = waiverFile(text);
  if (file.error) return { waivers: [], refusals: [waiverRefusal(0, null, file.error)] };
  const waivers = [];
  const refusals = [];
  for (let i = 0; i < file.entries.length; i++) {
    const read = waiverFromEntry(file.entries[i], i, today);
    if (read.waiver) waivers.push(read.waiver);
    else refusals.push(read.refusal);
  }
  return { waivers, refusals };
}

function waiverFileText(root) {
  try {
    return readFileSync(join(root, PROBE_WAIVER_FILE), "utf8");
  } catch {
    return null;
  }
}

export function probeHostWaiverRefusals(waivers, hostCensus) {
  const kept = [];
  const refusals = [];
  for (const w of waivers) {
    const host = hostCensus?.[w.step]?.outcome;
    if (host === "fail" || host === "capability") {
      refusals.push({ index: w.index, step: w.step, why: `excuses a host failure (host census: ${host}) — waivers are container-only` });
      continue;
    }
    kept.push(w);
  }
  return { waivers: kept, refusals };
}

function failingOutcome(outcome) {
  return outcome === "fail" || outcome === "capability";
}

function probeBucket(hf, cf) {
  if (hf && cf) return "both";
  if (cf) return "container-only";
  if (hf) return "host-only";
  return "pass-both";
}

export function probeDifferential(hostCensus, containerCensus) {
  const steps = [...new Set([...Object.keys(hostCensus ?? {}), ...Object.keys(containerCensus ?? {})])].sort();
  return steps.map((step) => {
    const host = hostCensus?.[step]?.outcome ?? "not-run";
    const container = containerCensus?.[step]?.outcome ?? "not-run";
    return { step, host, container, bucket: probeBucket(failingOutcome(host), failingOutcome(container)) };
  });
}

function classifyProbeAttempt(a) {
  const cls = classifyBaselineAttempt(a);
  if (cls.verdict === "green" && Object.keys(cls.parsed?.census ?? {}).length === 0) {
    return { ...cls, verdict: "unknown", kind: "unknown", note: "no step output captured" };
  }
  return cls;
}

function misconfiguredProbeVerdict(gate) {
  if (Array.isArray(gate?.argv) && gate.argv.length > 0 && gate.timeoutSecs > 0) return null;
  return { verdict: "unknown", kind: "unknown", step: null, domain: null, install: null, note: "misconfigured probe gate", parsed: { census: {} } };
}

function probeFailingSteps(census) {
  return Object.entries(census)
    .filter(([, v]) => failingOutcome(v.outcome))
    .map(([step, v]) => ({ step, outcome: v.outcome, install: v.install ?? null }));
}

function probeSuiteFailure(classification) {
  return {
    step: classification.step ?? classification.domain ?? "suite",
    outcome: classification.kind === "capability" ? "capability" : "fail",
    install: classification.install ?? null,
  };
}

function probeFailingSet(classification) {
  if (classification.verdict === "unknown" || !classification.parsed) return null;
  const failing = probeFailingSteps(classification.parsed.census ?? {});
  if (classification.verdict === "green" || failing.length > 0) return failing;
  return [probeSuiteFailure(classification)];
}

function applyWaivers(failing, waivers) {
  const consumed = [];
  const unwaivered = [];
  const pool = [...(waivers ?? [])];
  for (const f of failing) {
    const idx = pool.findIndex((w) => w.step === f.step);
    if (idx < 0) {
      unwaivered.push(f);
      continue;
    }
    consumed.push({ ...pool[idx], outcome: f.outcome });
    pool.splice(idx, 1);
  }
  return { consumed, unwaivered };
}

export function probeVerdict({ classification, waivers }) {
  const failing = probeFailingSet(classification);
  if (failing === null) return { verdict: "unknown", consumed: [], unwaivered: [], failing: [] };
  const { consumed, unwaivered } = applyWaivers(failing, waivers);
  if (unwaivered.length > 0) return { verdict: "red", consumed, unwaivered, failing };
  return { verdict: consumed.length > 0 ? "green-modulo-waivers" : "green", consumed, unwaivered, failing };
}

async function probeExecBounded({ sandbox, argv, timeoutSecs, logPath }) {
  const q = (a) => (/^[A-Za-z0-9_/.=:-]+$/.test(String(a)) ? String(a) : `'${String(a).replaceAll("'", `'\\''`)}'`);
  const command = ["CI=true", ...argv].map(q).join(" ") + " 2>&1";
  const started = Date.now();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    sandbox.close().catch(() => {});
  }, timeoutSecs * 1000);
  try {
    const r = await sandbox.exec(command, {
      onLine: (line) => {
        try {
          appendFileSync(logPath, `${line}\n`);
        } catch {}
      },
    });
    return { status: r.exitCode, timedOut, error: null, durationSecs: Math.round((Date.now() - started) / 1000) };
  } catch (e) {
    return { status: -1, timedOut, error: e?.message ?? String(e), durationSecs: Math.round((Date.now() - started) / 1000) };
  } finally {
    clearTimeout(timer);
  }
}

async function probeTeardown({ handle, branch, root }) {
  try {
    if (handle) await handle.close();
  } catch {}
  if (branch && gitOut(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], root)) gitOut(["branch", "-D", branch], root);
}

function probeLine({ sha, verdict, durationSecs, consumed, unwaivered, retried, note }) {
  const head = `==> AFK probe: ${String(sha).slice(0, 12)} · ${verdict} · ${durationSecs}s`;
  if (verdict === "green") return head;
  if (verdict === "green-modulo-waivers") return `${head} · waived: ${consumed.map((w) => w.step).join(", ")}`;
  if (verdict === "red") return `${head} · failed: ${unwaivered.map((f) => f.step).join(", ") || "suite"}`;
  return `${head} · no verdict${retried ? " after one retry" : ""}${note ? ` (${note})` : ""}`;
}

function attemptCountText(n) {
  return `${n} attempt${n === 1 ? "" : "s"}`;
}

function probeArtifactBaselineLine(b) {
  if (!b) return "host baseline: unavailable";
  return `host baseline: \`${b.verdict}${PROBE_HOST_QUALIFIER}\` in ${b.durationSecs}s — record \`${b.record}\``;
}

function probeArtifactDifferentialRows(differential) {
  return ["| step | host | container | reading |", "|---|---|---|---|", ...differential.map((d) => `| ${d.step} | ${d.host} | ${d.container} | ${d.bucket} |`)];
}

function probeArtifactWaiverLines(consumed) {
  if (consumed.length === 0) return ["none — the probe's green is waiver-free"];
  return consumed.map((w) => `- \`${w.step}\` (${w.outcome}) — ${w.reason} (#${w.ticket}, expires ${w.expiry})`);
}

function probeArtifactRefusalLines(refusals) {
  if (refusals.length === 0) return ["none"];
  return refusals.map((r) => `- entry ${r.index}${r.step ? ` (\`${r.step}\`)` : ""}: ${r.why} — refused waivers are not honored; the step's failure counts`);
}

function probeArtifact({ sha, record }) {
  const lines = [
    `# AFK container probe — ${String(sha).slice(0, 12)}`,
    "",
    `verdict: \`${record.verdict}${PROBE_CONTAINER_QUALIFIER}\``,
    probeArtifactBaselineLine(record.baseline),
    `container probe: ${record.durationSecs}s (bound ${record.boundSecs}s, ${attemptCountText(record.attempts.length)})`,
    "",
    `## Differential — host${PROBE_HOST_QUALIFIER} vs container${PROBE_CONTAINER_QUALIFIER}, per step`,
    "",
    ...probeArtifactDifferentialRows(record.differential),
    "",
    "## Waivers consumed",
    "",
    ...probeArtifactWaiverLines(record.waivers.consumed),
    "",
    "## Waiver refusals (read-time)",
    "",
    ...probeArtifactRefusalLines(record.waivers.refusals),
    "",
  ];
  if (record.failing.length > 0) lines.push(`unwaivered failures: ${record.failing.map((f) => f.step).join(", ")}`);
  lines.push(`raw transcripts: ${record.logs.length > 0 ? record.logs.join(", ") : "(none kept)"}`);
  lines.push("");
  return lines.join("\n");
}

function probeFailureText(f) {
  return f.outcome === "capability" ? `${f.step} cannot run here: ${f.install ?? "unparsed"}` : f.step;
}

function probeContainerOnlySteps(unwaivered, differential) {
  return unwaivered.filter((f) => differential.find((d) => d.step === f.step)?.bucket === "container-only").map((f) => f.step);
}

function probeRedDetail(unwaivered, differential) {
  const containerOnly = probeContainerOnlySteps(unwaivered, differential);
  const steps = unwaivered.map(probeFailureText).join(", ") || "suite";
  return `${steps}${containerOnly.length > 0 ? ` (container-only: ${containerOnly.join(", ")})` : ""}`;
}

function probeNoVerdictDetail(last, retried) {
  return `no verdict${retried ? " after one retry" : ""} (${last.note ?? "killed, crashed or lost"})`;
}

function probeRefusalDetail({ verdict, unwaivered, differential, last, retried }) {
  return verdict === "red" ? probeRedDetail(unwaivered, differential) : probeNoVerdictDetail(last, retried);
}

function probeRefusal({ verdict, last, unwaivered, differential, sha, attempts, retried, record = null }) {
  const detail = probeRefusalDetail({ verdict, unwaivered, differential, last, retried });
  return {
    refusal: {
      kind: last.kind ?? "unknown",
      detail: `container probe ${verdict} at ${String(sha).slice(0, 12)}: ${detail} — captured output: ${attempts.at(-1)?.log ?? "(none)"}; record: .sandcastle/${PROBE_RECORD}; artifact: .sandcastle/outbox/${PROBE_ARTIFACT}`,
    },
    stopReason: `container probe ${verdict === "unknown" ? "unknown — treated as red" : "red"} — no ticket session starts until the repair path has run`,
    record,
  };
}

function probeLogText(logPath) {
  try {
    return readFileSync(logPath, "utf8");
  } catch {
    return "";
  }
}

async function runProbeAttempt({ root, gate, sandbox, hooks, createSandbox, sha, branch, log, now, onHandle }) {
  const logPath = join(root, log);
  const startedAt = new Date(now()).toISOString();
  const startedMs = now();
  let handle = null;
  let a = null;
  try {
    handle = await createSandbox({ branch, baseBranch: sha, cwd: root, sandbox, hooks });
  } catch (e) {
    a = { status: -1, timedOut: false, error: `the probe sandbox could not start: ${e?.message ?? e}`, output: "" };
  }
  onHandle(handle);
  if (handle) a = await probeExecBounded({ sandbox: handle, argv: gate.argv, timeoutSecs: gate.timeoutSecs, logPath });
  a.output = probeLogText(logPath);
  a.log = log;
  a.startedAt = startedAt;
  a.finishedAt = new Date(now()).toISOString();
  a.durationSecs = a.durationSecs ?? Math.round((now() - startedMs) / 1000);
  const cls = classifyProbeAttempt(a);
  return {
    handle,
    last: { ...cls, durationSecs: a.durationSecs },
    attempt: { verdict: cls.verdict, durationSecs: a.durationSecs, startedAt, finishedAt: a.finishedAt, log },
  };
}

async function runProbeAttempts({ root, gate, sandbox, hooks, createSandbox, sha, stamp, now, errOut }) {
  const attempts = [];
  let last = null;
  let live = { handle: null, branch: null };
  try {
    for (let attempt = 1; attempt <= 2; attempt++) {
      const branch = `${PROBE_BRANCH_PREFIX}${stamp}-a${attempt}`;
      const log = join(".sandcastle", "logs", `probe-${stamp}-a${attempt}.log`);
      live = { handle: null, branch };
      const one = await runProbeAttempt({
        root,
        gate,
        sandbox,
        hooks,
        createSandbox,
        sha,
        branch,
        log,
        now,
        onHandle: (handle) => {
          live = { handle, branch };
        },
      });
      attempts.push(one.attempt);
      last = one.last;
      if (last.verdict !== "unknown" || attempt === 2) break;
      errOut.write(`AFK queue: the container probe could not produce a verdict (unknown: ${last.note ?? "no cause named"}) — retrying once.\n`);
      await probeTeardown({ handle: one.handle, branch, root });
      live = { handle: null, branch: null };
    }
  } finally {
    await probeTeardown({ ...live, root });
  }
  return { attempts, last };
}

function probeWaiverReport({ root, now, hostCensus, errOut }) {
  const text = waiverFileText(root);
  const read = text === null ? { waivers: [], refusals: [] } : parseWaivers(text, { nowMs: now() });
  const hostCheck = probeHostWaiverRefusals(read.waivers, hostCensus);
  const allRefusals = [...read.refusals, ...hostCheck.refusals];
  if (allRefusals.length > 0) {
    errOut.write(`AFK queue: the waiver file refused ${allRefusals.length} entr${allRefusals.length === 1 ? "y" : "ies"}: ${allRefusals.map((r) => `${r.step ?? `#${r.index}`} (${r.why})`).join("; ")} — refused waivers are not honored; the steps' failures count.\n`);
  }
  return { waivers: hostCheck.waivers, allRefusals };
}

async function probeAttemptRecords({ misconfigured, ...args }) {
  if (misconfigured) return { attempts: [], last: misconfigured };
  return await runProbeAttempts(args);
}

function probeRecord({ now, sha, gate, attempts, last, verdict, hostCensus, census, differential, waivers, consumed, allRefusals, unwaivered, baseline }) {
  return {
    ranAt: attempts[0]?.startedAt ?? new Date(now()).toISOString(),
    sha,
    verdict,
    durationSecs: last?.durationSecs ?? 0,
    boundSecs: gate?.timeoutSecs ?? PROBE_BOUND_FALLBACK_SECS,
    attempts,
    census,
    hostCensus,
    differential,
    waivers: { available: waivers.length, consumed, refusals: allRefusals },
    failing: unwaivered,
    baseline: baseline?.record
      ? { verdict: baseline.record.verdict, durationSecs: baseline.record.durationSecs, record: `.sandcastle/${BASELINE_RECORD}` }
      : null,
    logs: attempts.map((a) => a.log),
  };
}

function publishProbeRecord({ recordPath, artifactPath, record, sha, last, retried, errOut }) {
  writeRecordFile(recordPath, record);
  writeFileSync(artifactPath, probeArtifact({ sha, record }));
  errOut.write(`${probeLine({ sha, verdict: record.verdict, durationSecs: record.durationSecs, consumed: record.waivers.consumed, unwaivered: record.failing, retried, note: last?.note })}\n`);
}

async function runContainerProbe({ root, sandbox, hooks, gate, createSandbox, baseline, now, errOut, outboxDir, baseSha = null, checkOnly = false }) {
  const recordPath = join(root, ".sandcastle", PROBE_RECORD);
  const artifactPath = join(outboxDir, PROBE_ARTIFACT);
  mkdirSync(join(root, ".sandcastle", "logs"), { recursive: true });
  mkdirSync(outboxDir, { recursive: true });
  const sha = baseSha ?? gitOut(["rev-parse", "HEAD"], root) ?? "unknown";
  const stamp = new Date(now()).toISOString().replace(/[:.]/g, "-");
  const misconfigured = misconfiguredProbeVerdict(gate);
  const hostCensus = baseline?.record?.census ?? {};
  const { waivers, allRefusals } = probeWaiverReport({ root, now, hostCensus, errOut });
  const { attempts, last } = await probeAttemptRecords({ misconfigured, root, gate, sandbox, hooks, createSandbox, sha, stamp, now, errOut });
  const { verdict, consumed, unwaivered } = probeVerdict({ classification: last, waivers });
  const census = last?.parsed?.census ?? {};
  const differential = probeDifferential(hostCensus, census);
  const retried = attempts.length > 1;
  const record = probeRecord({
    now,
    sha,
    gate,
    attempts,
    last,
    verdict,
    hostCensus,
    census,
    differential,
    waivers,
    consumed,
    allRefusals,
    unwaivered,
    baseline,
  });
  if (!checkOnly) publishProbeRecord({ recordPath, artifactPath, record, sha, last, retried, errOut });
  if (verdict === "green" || verdict === "green-modulo-waivers") return { refusal: null, record };
  return probeRefusal({ verdict, last, unwaivered, differential, sha, attempts, retried, record });
}

function candidateTips(root) {
  const staging = gitOut(["rev-parse", "--verify", "--quiet", "refs/heads/afk/staging"], root) ?? "";
  if (!staging) return { why: "afk/staging does not exist" };
  const main = gitOut(["rev-parse", "main"], root) ?? "";
  if (!main) return { why: "main does not exist" };
  const stagingTree = gitOut(["rev-parse", "afk/staging^{tree}"], root) ?? "";
  const mainTree = gitOut(["rev-parse", "main^{tree}"], root) ?? "";
  if (!stagingTree || !mainTree) return { why: "the tips of afk/staging and main could not be read" };
  return { staging, main, stagingTree, mainTree };
}

function rebasedCandidate({ root, staging, main, mergeBase }) {
  mkdirSync(join(root, "tmp"), { recursive: true });
  const wt = join(root, "tmp", `afk-candidate-freeze-${process.pid}-${Date.now().toString(36)}`);
  let wtActive = false;
  const cleanup = () => {
    if (!wtActive) return;
    gitOut(["rebase", "--abort"], wt);
    gitOut(["worktree", "remove", "--force", wt], root);
    rmSync(wt, { recursive: true, force: true });
    wtActive = false;
  };
  try {
    gitOut(["worktree", "add", "--detach", wt, staging], root);
    wtActive = existsSync(wt);
    if (!wtActive) return { why: "the candidate freeze worktree could not be created under tmp/" };
    const rebased = gitOut(["rebase", "--onto", main, mergeBase], wt);
    if (rebased === null) return { why: "the candidate rebase onto main's tip conflicts or fails — the phase skips rather than fight a merge" };
    const sha = gitOut(["rev-parse", "HEAD"], wt) ?? "";
    const tree = gitOut(["rev-parse", "HEAD^{tree}"], wt) ?? "";
    if (!sha || !tree) return { why: "the candidate rebase onto main's tip could not be read back" };
    return { candidate: { sha, tree, stagingTip: staging, mainTip: main, mergeBase, rebased: true } };
  } finally {
    cleanup();
  }
}

export function selectLandingCandidate(root) {
  const tips = candidateTips(root);
  if (tips.why) return { candidate: null, why: tips.why };
  const { staging, main, stagingTree, mainTree } = tips;
  if (stagingTree === mainTree) return { candidate: null, why: "afk/staging and main hold the same tree — nothing to pre-verify" };
  const mergeBase = gitOut(["merge-base", "main", "afk/staging"], root) ?? "";
  if (!mergeBase) return { candidate: null, why: "afk/staging and main share no merge base" };
  if (mergeBase === main) return { candidate: { sha: staging, tree: stagingTree, stagingTip: staging, mainTip: main, mergeBase, rebased: false }, why: null };
  const frozen = rebasedCandidate({ root, staging, main, mergeBase });
  return frozen.candidate ? { candidate: frozen.candidate, why: null } : { candidate: null, why: frozen.why };
}

function candidateBucket({ container, host }) {
  const cf = failingOutcome(container);
  const hf = failingOutcome(host);
  if (hf && cf) return "both";
  if (cf) return "container-only";
  if (hf) return "host-only";
  if (host === "not-run") return container === "not-run" ? "neither" : "host-not-run";
  if (container === "not-run") return "container-not-run";
  return "pass-both";
}

export function candidateDifferential(containerCensus, hostCensus) {
  const steps = [...new Set([...Object.keys(containerCensus ?? {}), ...Object.keys(hostCensus ?? {})])].sort();
  return steps.map((step) => {
    const container = containerCensus?.[step]?.outcome ?? "not-run";
    const host = hostCensus?.[step]?.outcome ?? "not-run";
    return { step, container, host, bucket: candidateBucket({ container, host }) };
  });
}

function candidateLine({ sha, container, host, containerSecs, hostSecs, failed, unverified, reused }) {
  const head = `==> AFK candidate: ${String(sha).slice(0, 12)} · container ${container} · host ${host} · ${containerSecs}s+${hostSecs}s · diagnostic`;
  const tail = [];
  if (reused) tail.push("host pass reused");
  if (failed.length > 0) tail.push(`failed: ${failed.map((f) => `${f.step} (${f.bucket})`).join(", ")}`);
  if (unverified) tail.push("container unverified");
  return tail.length > 0 ? `${head} · ${tail.join(" · ")}` : head;
}

function candidateArtifactSkipLines(record, lines) {
  lines.push(`no candidate ran — ${record.skipped.why}`);
  lines.push("the launch phases already judged the tree the sessions share.");
  lines.push("");
}

function candidateArtifactTreeLine(c) {
  return c.rebased
    ? `candidate tree: \`${c.tree}\` — afk/staging (${String(c.stagingTip).slice(0, 12)}) rebased onto main's tip (${String(c.mainTip).slice(0, 12)}); merge base ${String(c.mergeBase).slice(0, 12)}`
    : `candidate tree: \`${c.tree}\` — the afk/staging tip verbatim (main has not moved: merge base ${String(c.mergeBase).slice(0, 12)} is main's tip)`;
}

function candidateArtifactHostWhy(record) {
  if (record.host.reused) return "the recorded whole-tree pass was still fresh for this exact tree (tested tree + both tips unchanged) — reused, 0 executions";
  if (record.host.verdict === "not-run") return `not-run — ${record.host.why}`;
  return `fresh run of the boundary's own whole-tree executor in ${record.durations.hostSecs}s`;
}

function candidateArtifactDifferential(record, lines) {
  lines.push("## Differential — container@container-linux vs host@host-macos, per step");
  lines.push("");
  lines.push("| step | container | host | reading |");
  lines.push("|---|---|---|---|");
  for (const d of record.differential) lines.push(`| ${d.step} | ${d.container} | ${d.host} | ${d.bucket} |`);
  lines.push("");
}

function candidateArtifactPreExisting(record, lines) {
  if (record.preExisting.length > 0) {
    lines.push("pre-existing failures (already failed in the launch baseline/probe — the launch's waivers own them; not addressed here):");
    for (const p of record.preExisting) lines.push(`- \`${p.step}\` (${p.bucket})`);
  } else {
    lines.push("pre-existing failures: none");
  }
  lines.push("");
}

function candidateArtifactNewFailures(record, lines) {
  if (record.failing.length > 0) {
    lines.push(`new failures (absent from the launch baseline and probe): ${record.failing.map((f) => `${f.step} (${f.bucket})`).join(", ")}`);
  } else if (record.verdicts.container === "unknown") {
    lines.push("container unverified — the container run produced no verdict, so no container-side claim is made; the host run and the boundary stay the authority");
  } else {
    lines.push("new failures: none");
  }
  lines.push("");
}

function candidateArtifactWaiverLine(record) {
  const consumed = record.waivers.consumed.length === 0 ? "none consumed" : record.waivers.consumed.map((w) => `\`${w.step}\` (#${w.ticket}, expires ${w.expiry})`).join(", ");
  const refused = record.waivers.refusals.length === 0 ? "" : ` — refusals: ${record.waivers.refusals.map((r) => `${r.step ?? `#${r.index}`} (${r.why})`).join("; ")}`;
  return `waivers: ${consumed}${refused}`;
}

function candidateArtifactTail(record, lines) {
  lines.push(`whole-tree executions: ${record.budget.used} of ${record.budget.cap} budgeted for the night${record.budget.skipped.length > 0 ? ` — skipped by the budget: ${record.budget.skipped.join(", ")}` : ""}`);
  lines.push(candidateArtifactWaiverLine(record));
  lines.push(`launch baseline: \`${record.baseline.verdict}@host-macos\` — record \`${record.baseline.record}\``);
  lines.push(`launch probe: \`${record.probe.verdict}@container-linux\` — record \`${record.probe.record}\``);
  lines.push(`repair pending at run time: ${record.repairPending ? "yes — the startup boundary refused; this candidate's verdicts are diagnostic input for the repair session" : "no"}`);
  lines.push(`raw transcripts: ${record.container.logs.length > 0 ? record.container.logs.join(", ") : "(none kept)"}`);
  lines.push("");
}

function candidateArtifact({ record }) {
  const lines = [];
  lines.push(`# AFK landing-candidate verification — ${String(record.candidate?.sha ?? "none").slice(0, 12)}`);
  lines.push("");
  lines.push("mode: `diagnostic` — the candidate run predicts, never authorizes; the boundary's own whole-tree pass stays the authority.");
  lines.push("");
  if (record.skipped) {
    candidateArtifactSkipLines(record, lines);
    return lines.join("\n");
  }
  lines.push(candidateArtifactTreeLine(record.candidate));
  lines.push(`container run (system-full @container-linux): \`${record.verdicts.container}\` in ${record.durations.containerSecs}s — ${record.container.attempts.length} attempt${record.container.attempts.length === 1 ? "" : "s"}, bound ${record.container.boundSecs}s`);
  lines.push(`host run (system-full @host-macos): \`${record.verdicts.host}\`${record.host.reused ? " (pass reused)" : ""} — ${candidateArtifactHostWhy(record)}`);
  lines.push("");
  candidateArtifactDifferential(record, lines);
  candidateArtifactPreExisting(record, lines);
  candidateArtifactNewFailures(record, lines);
  candidateArtifactTail(record, lines);
  return lines.join("\n");
}

function candidateRefusal({ failing, hostRefusal, sha, attempts, record }) {
  const detail = `${failing.map((f) => `${f.step} (${f.bucket})`).join(", ") || "suite"} — container ${record.verdicts.container}, host ${record.verdicts.host}; captured output: ${attempts.at(-1)?.log ?? "(none)"}; record: .sandcastle/${CANDIDATE_RECORD}; artifact: .sandcastle/outbox/${CANDIDATE_ARTIFACT}`;
  return {
    refusal: {
      kind: hostRefusal?.kind ?? "suite",
      ...(hostRefusal?.repair ? { repair: hostRefusal.repair } : {}),
      ...(hostRefusal?.reds ? { reds: hostRefusal.reds } : {}),
      detail: `landing candidate red at ${String(sha).slice(0, 12)}: ${detail}`,
    },
    stopReason: `landing candidate red — no ticket session starts until the repair path has run`,
  };
}

function candidateWaivers({ root, now, baselineCensus, errOut }) {
  const text = waiverFileText(root);
  const read = text === null ? { waivers: [], refusals: [] } : parseWaivers(text, { nowMs: now() });
  const { waivers } = probeHostWaiverRefusals(read.waivers, baselineCensus);
  if (read.refusals.length > 0) {
    errOut.write(`AFK queue: the waiver file refused ${read.refusals.length} entr${read.refusals.length === 1 ? "y" : "ies"}: ${read.refusals.map((r) => `${r.step ?? `#${r.index}`} (${r.why})`).join("; ")} — refused waivers are not honored; the steps' failures count.\n`);
  }
  return { waivers, refusals: read.refusals };
}

async function runCandidateAttempt({ root, cand, sandbox, hooks, gate, createSandbox, stamp, attempt, now }) {
  const branch = `${CANDIDATE_BRANCH_PREFIX}${stamp}-a${attempt}`;
  const log = join(".sandcastle", "logs", `candidate-${stamp}-a${attempt}.log`);
  const logPath = join(root, log);
  const startedAt = new Date(now()).toISOString();
  const startedMs = now();
  let handle = null;
  let a = null;
  try {
    handle = await createSandbox({ branch, baseBranch: cand.sha, cwd: root, sandbox, hooks });
  } catch (e) {
    a = { status: -1, timedOut: false, error: `the candidate sandbox could not start: ${e?.message ?? e}`, output: "" };
  }
  if (handle) a = await probeExecBounded({ sandbox: handle, argv: gate.argv, timeoutSecs: gate.timeoutSecs, logPath });
  a.output = probeLogText(logPath);
  a.log = log;
  a.startedAt = startedAt;
  a.finishedAt = new Date(now()).toISOString();
  a.durationSecs = a.durationSecs ?? Math.round((now() - startedMs) / 1000);
  const cls = classifyProbeAttempt(a);
  return {
    handle,
    branch,
    attempt: { verdict: cls.verdict, durationSecs: a.durationSecs, startedAt, finishedAt: a.finishedAt, log },
    last: { ...cls, durationSecs: a.durationSecs },
  };
}

async function runCandidateContainer({ root, cand, sandbox, hooks, gate, createSandbox, stamp, budget, now, errOut }) {
  const attempts = [];
  const misconfigured = misconfiguredProbeVerdict(gate);
  let last = misconfigured;
  let live = { handle: null, branch: null };
  if (misconfigured) return { attempts, last };
  try {
    for (let attempt = 1; attempt <= 2; attempt++) {
      if (budget.used >= budget.cap) {
        budget.skipped.push(`container attempt ${attempt}`);
        break;
      }
      budget.used++;
      const one = await runCandidateAttempt({ root, cand, sandbox, hooks, gate, createSandbox, stamp, attempt, now });
      live = { handle: one.handle, branch: one.branch };
      attempts.push(one.attempt);
      last = one.last;
      if (last.verdict !== "unknown" || attempt === 2) break;
      errOut.write(`AFK queue: the candidate's container run could not produce a verdict (unknown: ${last.note ?? "no cause named"}) — retrying once.\n`);
      await probeTeardown({ ...live, root });
      live = { handle: null, branch: null };
    }
  } finally {
    await probeTeardown({ ...live, root });
  }
  return { attempts, last };
}

async function runCandidateHostPhase({ root, cand, hostGate, containerVerdict, budget, now, errOut }) {
  const host = { verdict: "not-run", durationSecs: 0, reused: false, census: null, refusal: null, why: null };
  let hostRefusal = null;
  let hostTranscript = null;
  if (containerVerdict === "red") {
    host.why = "the container red pre-empts it — the cheap failure names the regression; the boundary's own gates judge the landing when the repair lands";
  } else if (budget.used >= budget.cap) {
    budget.skipped.push("host run");
    host.why = "the whole-tree execution budget is exhausted";
  } else {
    const pre = candidateHostGatePrecheck({ root, tip: cand.sha, head: cand.mainTip, tree: cand.tree, gate: hostGate });
    if (pre.refusal) {
      hostRefusal = pre.refusal;
      host.verdict = "red";
      host.refusal = { kind: pre.refusal.kind, detail: pre.refusal.detail };
    } else if (pre.reused) {
      host.verdict = "green";
      host.reused = true;
    } else {
      budget.used++;
      const startedMs = now();
      const r = await runCandidateHostGate({ root, tree: cand.tree, tip: cand.sha, head: cand.mainTip, gate: hostGate, out: errOut, commit: cand.sha });
      host.durationSecs = Math.round((now() - startedMs) / 1000);
      if (r.refusal) {
        hostRefusal = r.refusal;
        host.verdict = "red";
        host.refusal = { kind: r.refusal.kind, detail: r.refusal.detail };
      } else {
        hostTranscript = r.transcript;
        host.verdict = "green";
      }
    }
  }
  return { host, hostRefusal, hostTranscript };
}

function candidateHostCensus({ host, containerCensus, hostTranscript }) {
  if (host.reused) return Object.fromEntries(Object.keys(containerCensus).map((s) => [s, { outcome: "pass" }]));
  if (hostTranscript) return parseBaselineOutput(hostTranscript).census ?? {};
  return null;
}

function candidateFailures({ differential, launchFailedSteps, hostVerdict }) {
  const preExisting = [];
  const failing = [];
  for (const d of differential) {
    if (d.bucket !== "both" && d.bucket !== "container-only" && d.bucket !== "host-only") continue;
    if (launchFailedSteps.has(d.step)) {
      preExisting.push({ step: d.step, bucket: d.bucket });
      continue;
    }
    failing.push({ step: d.step, bucket: d.bucket, container: d.container, host: d.host });
  }
  if (hostVerdict === "red" && failing.length === 0) {
    failing.push({ step: "suite", bucket: "host-only", container: "not-run", host: "fail" });
  }
  return { preExisting, failing };
}

function launchFailedSteps({ baseline, probe }) {
  return new Set(
    [...Object.entries(baseline?.record?.census ?? {}), ...Object.entries(probe?.record?.census ?? {})]
      .filter(([, v]) => failingOutcome(v.outcome))
      .map(([s]) => s),
  );
}

function skippedCandidateRecord({ sel, state, budget, baselinePtr, probePtr, now }) {
  return {
    ranAt: new Date(now()).toISOString(),
    mode: "diagnostic",
    skipped: { why: sel.why },
    candidate: null,
    repairPending: Boolean(state?.pendingAbsorb),
    budget,
    baseline: baselinePtr,
    probe: probePtr,
  };
}

function candidateRecord({ now, attempts, cand, state, containerVerdict, containerSecs, gate, attemptsLogs, containerCensus, host, hostCensus, differential, preExisting, failing, waivers, consumed, refusals, budget, baselinePtr, probePtr }) {
  return {
    ranAt: attempts[0]?.startedAt ?? new Date(now()).toISOString(),
    mode: "diagnostic",
    skipped: null,
    candidate: cand,
    repairPending: Boolean(state?.pendingAbsorb),
    container: { verdict: containerVerdict, durationSecs: containerSecs, boundSecs: gate?.timeoutSecs ?? PROBE_BOUND_FALLBACK_SECS, attempts, census: containerCensus, logs: attemptsLogs },
    host: { verdict: host.verdict, durationSecs: host.durationSecs, reused: host.reused, census: hostCensus, refusal: host.refusal, why: host.why },
    durations: { containerSecs, hostSecs: host.durationSecs },
    verdicts: { container: containerVerdict, host: host.verdict },
    differential,
    preExisting,
    failing,
    waivers: { available: waivers.length, consumed, refusals },
    budget: { used: budget.used, cap: budget.cap, skipped: budget.skipped },
    baseline: baselinePtr,
    probe: probePtr,
  };
}

function candidateContainerRecord({ record, cand }) {
  return {
    ranAt: record.ranAt,
    sha: cand.sha,
    verdict: record.verdicts.container,
    census: record.container.census ?? {},
    failing: probeFailingSteps(record.container.census ?? {}),
    logs: record.container.logs ?? [],
  };
}

function candidateRedNames(failing) {
  return failing.map((f) => `${f.step} (${f.bucket})`).join(", ");
}

function declareCandidateRed({ root, cand, record, failing, gate, createSandbox, sandbox, hooks, now, errOut, outboxDir, state, turn }) {
  const fresh = declaredRedBaseline(root, candidateContainerRecord({ record, cand }));
  const prior = state?.declaredRed ?? null;
  const declared = {
    ...fresh,
    steps: [...new Set([...(prior?.steps ?? []), ...fresh.steps])].sort(),
    tests: [...new Set([...(prior?.tests ?? []), ...fresh.tests])].sort(),
  };
  const file = writeDeclaredRed(root, declared, { issueNumber: null, firstFailure: candidateRedNames(failing), source: "landing candidate" });
  state.declaredRed = declared;
  errOut.write(
    `AFK queue: the landing candidate is red on the entry tree (${candidateRedNames(failing)}) — this is noted, not a reason to stop: the night's sessions start, and a landing is refused only when the container's failing set grows beyond { steps: [${declared.steps.join(", ")}], tests: [${declared.tests.join(", ")}] } (.sandcastle/${DECLARED_RED_FILE}). Only a NEW failure may not publish.\n`,
  );
  if (turn?.syncArgs) {
    turn.syncArgs.declaredRed = {
      baseline: declared,
      check: declaredRedCheck({ root, gate, createSandbox, sandbox, hooks, now, errOut, outboxDir, baseline: declared }),
    };
  }
  return { ...declared, file, source: "landing candidate" };
}

async function runLandingCandidate({ root, sandbox, hooks, gate, createSandbox, hostGate, baseline, probe, turn, state, now, errOut, outboxDir }) {
  const recordPath = join(root, ".sandcastle", CANDIDATE_RECORD);
  const artifactPath = join(outboxDir, CANDIDATE_ARTIFACT);
  mkdirSync(join(root, ".sandcastle", "logs"), { recursive: true });
  mkdirSync(outboxDir, { recursive: true });
  const stamp = new Date(now()).toISOString().replace(/[:.]/g, "-");
  const budget = { used: 0, cap: CANDIDATE_BUDGET_CAP, skipped: [] };
  const baselinePtr = baseline?.record ? { verdict: baseline.record.verdict, record: `.sandcastle/${BASELINE_RECORD}` } : null;
  const probePtr = probe?.record ? { verdict: probe.record.verdict, record: `.sandcastle/${PROBE_RECORD}` } : null;
  const launchFailed = launchFailedSteps({ baseline, probe });
  const sel = selectLandingCandidate(root);
  if (!sel.candidate) {
    const record = skippedCandidateRecord({ sel, state, budget, baselinePtr, probePtr, now });
    writeRecordFile(recordPath, record);
    writeFileSync(artifactPath, candidateArtifact({ record }));
    errOut.write(`AFK queue: no landing candidate — ${sel.why}; the launch phases already judged the tree the sessions share.\n`);
    return { refusal: null, record };
  }
  const cand = sel.candidate;
  const { waivers, refusals } = candidateWaivers({ root, now, baselineCensus: baseline?.record?.census ?? {}, errOut });
  const { attempts, last } = await runCandidateContainer({ root, cand, sandbox, hooks, gate, createSandbox, stamp, budget, now, errOut });
  const { verdict: containerVerdict, consumed } = probeVerdict({ classification: last, waivers });
  const containerCensus = last?.parsed?.census ?? {};
  const containerSecs = last?.durationSecs ?? 0;
  const { host, hostRefusal, hostTranscript } = await runCandidateHostPhase({ root, cand, hostGate, containerVerdict, budget, now, errOut });
  const hostCensus = candidateHostCensus({ host, containerCensus, hostTranscript });
  const differential = candidateDifferential(containerCensus, hostCensus);
  const { preExisting, failing } = candidateFailures({ differential, launchFailedSteps: launchFailed, hostVerdict: host.verdict });
  const record = candidateRecord({
    now,
    attempts,
    cand,
    state,
    containerVerdict,
    containerSecs,
    gate,
    attemptsLogs: attempts.map((a) => a.log),
    containerCensus,
    host,
    hostCensus,
    differential,
    preExisting,
    failing,
    waivers,
    consumed,
    refusals,
    budget,
    baselinePtr,
    probePtr,
  });
  writeRecordFile(recordPath, record);
  writeFileSync(artifactPath, candidateArtifact({ record }));
  errOut.write(
    `${candidateLine({ sha: cand.sha, container: containerVerdict, host: host.verdict, containerSecs, hostSecs: host.durationSecs, failed: failing, unverified: containerVerdict === "unknown", reused: host.reused })}\n`,
  );
  if (failing.length === 0) return { refusal: null, record };
  const hostOnly = failing.filter((f) => f.bucket === "host-only" || f.container === "pass");
  if (hostOnly.length > 0) return candidateRefusal({ failing: hostOnly, hostRefusal, sha: cand.sha, attempts, record });
  const declaredRed = declareCandidateRed({ root, cand, record, failing, gate, createSandbox, sandbox, hooks, now, errOut, outboxDir, state, turn });
  return { refusal: null, record, declaredRed };
}

function queueBudgets({ maxTickets, maxMinutes, errOut }) {
  const tickets = maxTickets !== undefined ? { value: maxTickets, warning: null } : maxTicketsSetting(process.env.AFK_MAX_TICKETS);
  const minutes = maxMinutes !== undefined ? { value: maxMinutes, warning: null } : maxMinutesSetting(process.env.AFK_MAX_MINUTES);
  for (const warning of [tickets.warning, minutes.warning]) if (warning) errOut.write(`${warning}\n`);
  return { tickets, minutes };
}

function nightState({ startedAt, minutesValue }) {
  return {
    startedAt: new Date(startedAt).toISOString(),
    deadlineMinutes: minutesValue,
    floor: null,
    baseline: null,
    probe: null,
    probeRecord: null,
    probeRepair: null,
    candidate: null,
    candidateRecord: null,
    sessions: { ticket: 0, absorb: 0, repair: 0 },
    watchdogs: [],
    p2Stop: null,
    landings: [],
    parkedTonight: [],
  };
}

function landingRecorder({ root, ghFn, state, out, errOut, night, deepMinTickets }) {
  return ({ preMergeHead, head, hostBranch, via, rebaseFrom }) => {
    night.landings.push({
      head: head ? String(head).slice(0, 7) : null,
      via: landedVia(via, state.boundaryVia) ?? "ff",
      commits: preMergeHead && head ? revListWithSubjects(root, preMergeHead, head) : [],
    });
    return closeLandedTickets({ gh: ghFn, root, state, out, errOut, preMergeHead, head, hostBranch, via, rebaseFrom, deepMinTickets });
  };
}

function boundarySyncArgs({ root, onLanded, errOut, state, suiteGate, shapeGate, deepGate }) {
  return {
    repoRoot: root,
    onLanded,
    out: errOut,
    landedTickets: state.landed,
    ...(suiteGate ? { suiteGate } : {}),
    ...(shapeGate ? { shapeGate } : {}),
    ...(deepGate ? { deepGate } : {}),
  };
}

function deepMinTicketsOf(deepGate, deepDefaults) {
  return Number(deepGate?.minTickets) > 0 ? Number(deepGate.minTickets) : deepDefaults.minTickets;
}

async function runLaunchPhases({ root, sandbox, hooks, probeGate, probeSandbox, suiteGate, shapeGate, deepGate, deepDefaults, baselineGate, turn, state, summary, night, now, errOut, out, outboxDir, minutesValue, stop }) {
  const baselineOutcome = await baselinePhase({ root, baselineGate, ghFn: turn.ghFn, turn, state, summary, night, now, errOut, out, stop });
  if (baselineOutcome.stopped) return { stopped: true, exit: baselineOutcome.exit };
  const baseline = baselineOutcome.baseline;
  const probeOutcome = await probePhase({ root, sandbox, hooks, probeGate, probeSandbox, baseline, night, now, errOut, out, outboxDir, state, summary, gh: turn.ghFn, turn, stop });
  if (probeOutcome.stopped) return { stopped: true, exit: probeOutcome.exit };
  const probe = probeOutcome.probe;
  const floor = computeInvocationFloor({ root, baseline, candidate: null, suiteGate, shapeGate, deepGate, deepDefaults, landed: state.landed });
  night.floor = floor;
  const candidateOutcome = await candidatePhase({
    root,
    sandbox,
    hooks,
    probeGate,
    probeSandbox,
    suiteGate,
    baseline,
    probe,
    turn,
    state,
    night,
    now,
    errOut,
    out,
    outboxDir,
    minutesValue,
    startedAt: state.startedAt,
    initialFloor: floor,
    computeFloor: (candidate) => computeInvocationFloor({ root, baseline, candidate, suiteGate, shapeGate, deepGate, deepDefaults, landed: state.landed }),
    stop,
  });
  if (candidateOutcome.stopped) return { stopped: true, exit: candidateOutcome.exit };
  return { stopped: false, floor: candidateOutcome.floor };
}

function stopPiece(stopKind, floor) {
  if (stopKind === "floor") return `not started — the boundary floor (${floor.secs}s) holds the rest of the budget`;
  if (stopKind === "deadline") return "not started — the AFK_MAX_MINUTES budget expired";
  return null;
}

async function ticketLoop({ state, summary, turn, tickets, minutes, floor, night, now, ghFn, root, errOut, stop, outboxDir }) {
  while (true) {
    const action = await nextAction({ state, maxTickets: tickets.value, maxMinutes: minutes.value, floor, now, gh: ghFn, root, errOut });
    if (action.mode === "stop") {
      night.p2Stop = stopPiece(action.stopKind, floor);
      return stop(action.stopReason, action.exitCode, action.stopKind ?? null);
    }
    clearOutboxFor(action, outboxDir);
    clearSetupStatus(outboxDir);
    const outcome = await runAction({ action, state, summary, turn, floor, now });
    if (outcome.next === "stop") return stop(outcome.stopReason, outcome.exitCode);
  }
}

async function guardedTicketLoop(args) {
  try {
    return await ticketLoop(args);
  } catch (e) {
    args.errOut.write(`AFK queue: the loop crashed — ${e?.stack ?? e?.message ?? e}\n`);
    args.state.lastRefusal = { kind: "unknown", detail: `loop crashed: ${e?.message ?? e}` };
    args.summary.failed++;
    return args.stop("queue loop crashed", 1);
  }
}

export async function runQueue({
  repoRoot = resolve(import.meta.dirname, ".."),
  run,
  agent,
  sandbox,
  maxIterations = 20,
  ghToken = "",
  env = {},
  hooks = sandboxSetupHooks,
  gh = null,
  ghBin = "gh",
  maxTickets = undefined,
  maxMinutes = undefined,
  now = () => Date.now(),
  sessionRetries = parseNonNegative(process.env.AFK_SESSION_RETRIES, DEFAULT_SESSION_RETRIES),
  retryBackoffMs = parseNonNegative(process.env.AFK_RETRY_BACKOFF_MS, DEFAULT_RETRY_BACKOFF_MS),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  outboxDir = join(resolve(repoRoot), ".sandcastle", "outbox"),
  promptFileFallback = FALLBACK_BODY,
  suiteGate = null,
  shapeGate = null,
  deepGate = null,
  baselineGate = null,
  probeGate = null,
  probeSandbox = null,
  out = process.stdout,
  errOut = process.stderr,
} = {}) {
  const root = resolve(repoRoot);
  const ghFn = gh ?? makeGh({ ghToken, repoRoot: root, ghBin });
  const summary = { landed: 0, skipped: 0, absorbed: 0, failed: 0 };
  const { tickets, minutes } = queueBudgets({ maxTickets, maxMinutes, errOut });
  const state = loopState(now());
  mkdirSync(outboxDir, { recursive: true });
  const night = nightState({ startedAt: state.startedAt, minutesValue: minutes.value });
  const stop = (stopReason, exitCode, stopKind = null) =>
    exitFunnel({ stopReason, exitCode, stopKind, gh: ghFn, root, state, summary, out, errOut, night, now });
  const deepDefaults = defaultDeepGate(process.env);
  const deepMinTickets = deepMinTicketsOf(deepGate, deepDefaults);
  const onLanded = landingRecorder({ root, ghFn, state, out, errOut, night, deepMinTickets });
  const syncArgs = boundarySyncArgs({ root, onLanded, errOut, state, suiteGate, shapeGate, deepGate });

  for (const n of landedIssueNumbers(root)) state.landed.add(n);
  await reconcileParkedStartup({ gh: ghFn, root, file: fileOrUpdateMergeBlockedBug, errOut });
  for (const p of unlandedParked(root)) state.tried.add(p.ticket);
  await startupReconcile({ gh: ghFn, root, syncArgs, state, summary, errOut });
  if (state.startupStop) return stop(state.startupStop.stopReason, state.startupStop.exitCode);

  const promptTemplate = templateBody(root, promptFileFallback);
  const turn = { run, agent, sandbox, maxIterations, env, hooks, out, errOut, ghFn, outboxDir, root, promptTemplate, syncArgs, sessionRetries, retryBackoffMs, sleep, night };

  const launch = await runLaunchPhases({
    root,
    sandbox,
    hooks,
    probeGate,
    probeSandbox,
    suiteGate,
    shapeGate,
    deepGate,
    deepDefaults,
    baselineGate,
    turn,
    state,
    summary,
    night,
    now,
    errOut,
    out,
    outboxDir,
    minutesValue: minutes.value,
    stop,
  });
  if (launch.stopped) return launch.exit;
  return await guardedTicketLoop({ state, summary, turn, tickets, minutes, floor: launch.floor, night, now, ghFn, root, errOut, stop, outboxDir });
}

export async function landParkedBranch({ repoRoot, ticket, gh = null, out = process.stdout, errOut = process.stderr, suiteGate = null, shapeGate = null, deepGate = null }) {
  const root = resolve(repoRoot);
  const ghFn = gh ?? makeGh({ repoRoot: root });
  const state = loopState(Date.now());
  const night = nightState({ startedAt: state.startedAt, minutesValue: 0 });
  const deepMinTickets = deepMinTicketsOf(deepGate, defaultDeepGate(process.env));
  const onLanded = landingRecorder({ root, ghFn, state, out, errOut, night, deepMinTickets });
  const syncArgs = boundarySyncArgs({ root, onLanded, errOut, state, suiteGate, shapeGate, deepGate });
  return await landParkedReporting({ gh: ghFn, root, ticket, syncArgs, findBugs: findOpenMergeBlockedBugs, bugFor: bugForStrand });
}
