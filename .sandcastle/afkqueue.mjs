// afkqueue.mjs — the host-side ticket-queue loop (#260).
//
// Trunk-based dev, one commandment: a closed ticket must already be on
// main. Pre-#260 the AGENT closed its issue inside the sandbox — a close
// could land while its commits sat unmerged on afk/staging (or were never
// made), and main's history stopped implying the tracker. The spec's fix
// moves closure to the only place where "landed" is a git fact:
//
//   afk.sh (invoked once)
//   └─ main.mts: startupGuard → runQueue (this module):
//        1. pick: lowest-numbered open ready-for-agent issue, blockers
//           closed, not already tried this invocation, `#N:` subject not
//           already on main (that ticket is a CI straggler's job).
//        2. one ticket session: run() against afk/staging in the sandbox
//           with a GENERATED per-session prompt (the agent never sees the
//           queue, never closes anything).
//        3. boundary: endOfRunSync (deleteOnSuccess: true) — its success
//           path fires the closure derivation: the `#N:` subjects that
//           reached main are closed with the merge sha, still-open ones.
//        4. re-query → next session | a distinguishable end.
//
// The loop's invariants (each pinned by test/afkqueue.test.mjs):
//
//   skip invariant — a session that ends with nothing ahead of main is a
//     SKIP: merge nothing, close nothing, the ticket stays open with the
//     agent's blocked comment, and the invocation moves on without
//     re-picking it (the tried set).
//
//   absorb protocol — a non-ff refusal (main moved under the run) makes the
//     NEXT session an absorb/repair session: merge main INTO afk/staging (or
//     rebase afk/staging onto main — #267 directive 5; the staging branch is
//     host-local and never reaches origin, so the rewrite orphans nothing)
//     in the sandbox, retest, commit; the following boundary is then
//     fast-forwardable by construction and closes the absorbed tickets
//     ("landed via staging absorb"). One absorb attempt per invocation; an
//     absorb that still refuses stops the invocation non-zero. Before the
//     absorb is scheduled, the boundary ITSELF tries the #267 gated
//     reconcile merge (afksync.mjs): a clean non-ff whose merged tree passes
//     the suite lands as "landed via gated non-ff reconcile merge" and
//     counts as landed (absorbed stays untouched — no agent session was
//     spent); only a refusal (conflict / suite red / timeout / environmental)
//     schedules the repair session.
//
//   stranded startup — afk/staging present and NOT an ancestor of main at
//     invocation start (a previous invocation's refused boundary) means the
//     first session is an absorb session, before any pick. A staging tip
//     that IS an ancestor is stale-but-merged: best-effort `branch -d`
//     (safe: `-d` refuses unmerged) and pick normally.
//
//   token hygiene — main.mts captures GH_TOKEN BEFORE the ADR-0002 delete
//     and passes it here; it rides only this module's own gh calls (the env
//     object of the spawned process), never process.env (stays deleted —
//     the container leak path stays dead), never the prompt, never the
//     sandbox.
//
// The pick and the closures shell out to `gh` host-side (bounded exec, the
// afkreport watchdog spirit): a pick failure stops the invocation non-zero
// (queue state is unknowable), a closure failure warns and moves on (the
// issue stays open; the push straggler check closes it after the next
// landing). Every exit path — natural or mid-loop — prints the
// landed/skipped/absorbed/failed summary, and (#267) when commits are
// stranded on the staging branch it also files or updates the ONE open
// merge-blocked bug (label by cause, deduped by an HTML-comment marker,
// closed by the sweep when the strand lands) and says so in the summary:
// `stranded N · bug #X filed|updated|blocked` — never a silent strand.
//
// Plain ESM, zero dependencies: imported by main.mts (through tsx) and by
// test/afkqueue.test.mjs (bare node) alike; run() and the sandbox arrive
// injected so this module never imports the runner package.

import { execFile, execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { endOfRunSync, mergeBlockedLabel, STAGING_BRANCH } from "./afksync.mjs";

const GH_TIMEOUT_MS = 30_000; // bounded per call, watchdog-style — a hung gh degrades, never hangs
const DEFAULT_MAX_TICKETS = 10; // AFK_MAX_TICKETS; 0 = unlimited
const SUBJECT_SCAN_LIMIT = 500; // one capped subject scan per pick cycle
const MERGE_BLOCKED_TAG = "afk:merge-blocked"; // the body marker the dedupe + sweep key on (#267)
const MERGE_BLOCKED_TITLE = "AFK cannot merge afk/staging to main";

// ---------------------------------------------------------------------------
// git helpers (synchronous, like afksync.mjs — the lock's heartbeat worker
// keeps the lock fresh while a main thread stalls in git)
// ---------------------------------------------------------------------------

function gitOut(args, root) {
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}

// `#N:` subjects that already reached main's history — the pick's straggler
// exclusion (their issues belong to the push straggler check, or were never
// ours). One capped scan per pick cycle.
export function landedIssueNumbers(root, limit = SUBJECT_SCAN_LIMIT) {
  const subjects = gitOut(["log", "--format=%s", `-n${limit}`, "HEAD"], root);
  if (!subjects) return new Set();
  const out = new Set();
  for (const m of subjects.matchAll(/^#(\d+):/gm)) out.add(Number(m[1]));
  return out;
}

function revListWithSubjects(root, from, to) {
  // `git log --format` (one line per commit, newline-free %s) — NOT `rev-list
  // --format`, whose entries carry a `commit <sha>` header line and no blank
  // separator, which a block parser silently mashes into one garbage record.
  const out = gitOut(["log", "--reverse", "--format=%H %s", `${from}..${to}`], root);
  if (!out) return [];
  const commits = [];
  for (const line of out.split("\n")) {
    const m = line.match(/^([0-9a-f]{40}) (.*)$/);
    if (m) commits.push({ sha: m[1], short: m[1].slice(0, 7), subject: m[2] });
  }
  return commits;
}

// Issue numbers in first-appearance order from a landed commit list — the
// closure hook's parse of the subjects that reached the host branch.
// Whole numbers only (#182's class): a prefix like `#12x:` closes nothing.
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

function gitStatus(args, root) {
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8" }).status ?? 0;
  } catch (e) {
    return e.status ?? 1;
  }
}

// Stranded-branch detection: the staging branch exists and its tip is NOT an
// ancestor of main — a previous invocation's refused boundary. An absent
// branch or a merged (ancestor) tip is not stranded; the ancestor case is
// stale-but-merged and gets a best-effort `-d` cleanup (safe by `-d`'s own
// refusal contract).
export function stagingStranded(root) {
  const have = gitOut(["rev-parse", "--verify", "--quiet", STAGING_BRANCH], root);
  if (!have) return { stranded: false, stale: false, cleaned: false };
  if (gitStatus(["merge-base", "--is-ancestor", STAGING_BRANCH, "HEAD"], root) === 0) {
    const cleaned = gitOut(["branch", "-d", STAGING_BRANCH], root) !== null;
    return { stranded: false, stale: true, cleaned };
  }
  return { stranded: true, stale: false, cleaned: false };
}

// ---------------------------------------------------------------------------
// gh helpers — host-side only, bounded, token re-injected per invocation
// ---------------------------------------------------------------------------

function makeGh({ ghToken, repoRoot, ghBin = "gh", timeoutMs = GH_TIMEOUT_MS } = {}) {
  // The token rides ONLY this env object — process.env is never mutated
  // (main.mts deleted GH_TOKEN under ADR-0002; it stays deleted), and the
  // sandbox/container env is built by the runner from .sandcastle/.env.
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

// Every OPEN issue with the merge-blocked marker — the dedupe key (#267
// item 12: the host-local refusal record is a cache, not the key; a crash
// between create and record-write must not yield a duplicate). Unlabeled on
// purpose: the bug may be ready-for-human.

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
    return null; // fail-soft: the closure path degrades to the straggler check
  }
}

// ---------------------------------------------------------------------------
// the merge-blocked bug (#267 items 9–13) — the tracked, queued artifact of
// a final-boundary sync refusal. Filed/updated on EVERY exit path (the
// finalize below), deduped by the HTML-comment marker in the body, labeled
// by cause, closed by the sweep when the strand lands.
// ---------------------------------------------------------------------------

// Stranded-state probe: the staging branch exists AND holds commits the
// host branch lacks. A tip that IS an ancestor has landed (count 0).
function stagingAhead(root) {
  const tip = gitOut(["rev-parse", "--verify", "--quiet", STAGING_BRANCH], root);
  if (!tip) return { exists: false, tip: null, count: 0 };
  const c = gitOut(["rev-list", "--count", `HEAD..${STAGING_BRANCH}`], root);
  return { exists: true, tip, count: Number.parseInt(c ?? "0", 10) || 0 };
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

// Every OPEN issue carrying the marker, lowest first. At most one open
// merge-blocked bug exists at a time (#267 item 12); anything beyond the
// first is a pre-existing anomaly the dedupe refuses to grow. Labels come
// along: the pre-pick repair guard keys on the bug's OWN label (agent- vs
// human-actionable), not on whichever refusal happened to be last.
async function findOpenMergeBlockedBugs(gh) {
  const raw = await gh(["issue", "list", "--state", "open", "--limit", "200", "--json", "number,body,labels"]);
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new Error("gh issue list did not return a JSON array");
  return parsed.filter(isMergeBlockedBug).sort((a, b) => a.number - b.number);
}

const isAgentActionable = (bug) => (bug?.labels ?? []).some((l) => l?.name === "ready-for-agent");

function mergeBlockedBody({ tip, count, kind, refs, detail, repairFailures, update }) {
  const tail = String(detail ?? "").trim();
  return [
    `<!-- ${MERGE_BLOCKED_TAG} tip=${tip} -->`,
    "The end-of-run sync could not land the run's commits — they are stranded on `afk/staging` and nothing reached main (the landing rule: work that never reached main has not happened). This bug is the tracked, queued artifact of that refusal (#267 directive 3): the next invocation picks the repair up from here.",
    "",
    `- stranded tip: ${tip.slice(0, 7)} (${count} commit${count === 1 ? "" : "s"})`,
    update ? `- stranded at: ${new Date().toISOString()}` : null,
    `- classified reason: ${kind} — labeled ${mergeBlockedLabel(kind)} (${kind === "preflight" ? "environmental: the shared preflight refused — its named repair is the real blocker" : "see the reason below"})`,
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
    `2. Re-run \`bin/afk.sh\`: the boundary itself reconcile-merges a clean non-ff (gates: read-only merge-tree pre-check, the merged tree's suite under a hard bound, hooks active) — or, in a repair session, merge main INTO \`${STAGING_BRANCH}\` OR rebase \`${STAGING_BRANCH}\` onto main, suite green either way; the boundary then lands.`,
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

// File or update the merge-blocked bug from a stranded exit. Returns
// { status, number } with status "filed" | "updated" | "blocked" (gh
// unavailable — a warning, the exit code never changes, filing retries on
// the next invocation while the commits stay stranded), or null when
// nothing is stranded. Exactly ONE filing per exit despite mid-loop
// refusals: the finalize runs once, at the end.
async function fileOrUpdateMergeBlockedBug({ gh, root, kind, detail, repairFailed, errOut }) {
  const st = stagingAhead(root);
  if (!st.exists || st.count === 0) return null;
  const commits = revListWithSubjects(root, "HEAD", STAGING_BRANCH);
  const refs = orderedIssueNumbers(commits);
  let bugs = [];
  try {
    bugs = await findOpenMergeBlockedBugs(gh);
  } catch (e) {
    errOut.write(`AFK queue: the merge-blocked bug could not be filed — gh failed (${e?.message ?? e}); the refusal record and the guide remain the floor; filing retries on the next invocation while the commits stay stranded.\n`);
    return { status: "blocked", number: null };
  }
  const bug = bugs[0] ?? null;
  try {
    if (bug) {
      const prevFailures = mergeBlockedFailures(bug.body);
      const failures = repairFailed ? prevFailures + 1 : prevFailures;
      const haveTip = mergeBlockedTips(bug.body).includes(st.tip);
      // Comment always (a re-refusal with the same tip comments on the
      // existing bug); the body grows only when something changed — a new
      // tip appends, a failed repair attempt bumps the counter.
      await gh(["issue", "comment", String(bug.number), "--body", mergeBlockedComment({ tip: st.tip, count: st.count, kind, status: "updated" })]);
      if (!haveTip || failures !== prevFailures) {
        const section = mergeBlockedBody({ tip: st.tip, count: st.count, kind, refs, detail, repairFailures: failures, update: true });
        await gh(["issue", "edit", String(bug.number), "--body", `${bug.body.trimEnd()}\n\n${section}\n`]);
      }
      if (failures >= 2 && mergeBlockedLabel(kind) === "ready-for-agent") {
        // Two consecutive failed repair attempts → relabel + the runbook
        // (#267 item 13) — never let it sit silently ready-for-agent forever.
        await gh(["issue", "edit", String(bug.number), "--add-label", "ready-for-human", "--remove-label", "ready-for-agent"]);
        await gh(["issue", "comment", String(bug.number), "--body", REPAIR_RUNBOOK]);
        errOut.write(`AFK queue: two consecutive failed repair attempts on the merge-blocked bug (#${bug.number}) — relabeled ready-for-human with a self-contained runbook.\n`);
      }
      return { status: "updated", number: bug.number };
    }
    const raw = await gh(["issue", "create", "--title", `${MERGE_BLOCKED_TITLE} — ${kind}`, "--body", mergeBlockedBody({ tip: st.tip, count: st.count, kind, refs, detail, repairFailures: repairFailed ? 1 : 0, update: true }), "--label", mergeBlockedLabel(kind)]);
    const number = Number(String(raw).match(/issues\/(\d+)/)?.[1]);
    errOut.write(`AFK queue: stranded commits on ${STAGING_BRANCH} (tip ${st.tip.slice(0, 7)}, ${st.count} commit${st.count === 1 ? "" : "s"}) — merge-blocked bug ${Number.isFinite(number) ? `#${number} filed` : "created"} (label ${mergeBlockedLabel(kind)}).\n`);
    return { status: "filed", number: Number.isFinite(number) ? number : null };
  } catch (e) {
    errOut.write(`AFK queue: filing the merge-blocked bug failed — ${e?.message ?? e}; the refusal record and the guide remain the floor; filing retries on the next invocation while the commits stay stranded.\n`);
    return { status: "blocked", number: bug?.number ?? null };
  }
}

// The sweep (#267 item 12): close a landed merge-blocked bug. Two cells:
//   ancestor — any recorded tip is an ancestor of the host branch (the
//     strand landed; the closure comment names the landing sha);
//   rebase — the staging branch is gone or empty AND every recorded
//     `#<n>:` ref is closed (rewritten tips are never ancestors — the
//     patch-equivalence cell, rebase-safe).
// Returns the closed issue number, or null. Fail-soft: a close failure
// leaves the bug open (the pre-pick guard then marks it tried rather than
// spending a session).
async function sweepOneMergeBlockedBug(gh, root, bug, errOut) {
  const tips = mergeBlockedTips(bug.body);
  const refs = mergeBlockedRefs(bug.body);
  let closed = null;
  for (const tip of tips) {
    if (gitStatus(["merge-base", "--is-ancestor", tip, "HEAD"], root) === 0) {
      const landing = (gitOut(["rev-parse", "--short", "HEAD"], root) ?? "HEAD").slice(0, 7);
      const comment =
        `Landed on main in ${landing}: recorded stranded tip ${tip.slice(0, 7)} is now an ancestor of the host branch — the merge-blocked bug closes (the launcher's sweep, #267). ` +
        `Staging cleanup is the boundary's own (\`git branch -d\` after a landing; stale-but-merged tips are cleaned at the next startup).`;
      try {
        await gh(["issue", "close", String(bug.number), "--comment", comment]);
        closed = bug.number;
      } catch (e) {
        errOut.write(`AFK queue: closing the merge-blocked bug #${bug.number} failed — ${e?.message ?? e}; it stays open and retries at the next startup/pre-pick.\n`);
      }
      break;
    }
  }
  if (closed === null && refs.length > 0) {
    const st = stagingAhead(root);
    if (!st.exists || st.count === 0) {
      const states = await Promise.all(refs.map((n) => ghIssueState(gh, n)));
      if (states.length > 0 && states.every((s) => s === "CLOSED")) {
        try {
          await gh(["issue", "close", String(bug.number), "--comment", `Staging is ${st.exists ? "empty" : "gone"} and every recorded ticket ref (${refs.map((n) => `#${n}`).join(", ")}) is closed — the rebase repair cell: rewritten tips are never ancestors, the work landed patch-equivalent. The merge-blocked bug closes (the launcher's sweep, #267).`]);
          closed = bug.number;
        } catch (e) {
          errOut.write(`AFK queue: closing the merge-blocked bug #${bug.number} failed — ${e?.message ?? e}; it stays open and retries at the next startup/pre-pick.\n`);
        }
      }
    }
  }
  return closed;
}

async function sweepMergeBlockedBugs({ gh, root, errOut }) {
  let bugs = [];
  try {
    bugs = await findOpenMergeBlockedBugs(gh);
  } catch (e) {
    errOut.write(`AFK queue: the merge-blocked sweep could not query the tracker (${e?.message ?? e}) — it retries pre-pick and at the next startup.\n`);
    return [];
  }
  const closed = [];
  for (const bug of bugs) {
    const n = await sweepOneMergeBlockedBug(gh, root, bug, errOut);
    if (n != null) {
      closed.push(n);
      errOut.write(`AFK queue: merge-blocked bug #${n} closed — its strand has landed.\n`);
    }
  }
  return closed;
}

// Closure = one `gh issue close --comment`: the comment names the merge sha
// and the synced commits, then the close. Returns false on any failure
// (fail-soft — the issue stays open for the straggler check). `via` says how
// the boundary landed: "absorb" (the repair session merged main into
// staging), "reconcile" (the #267 gated non-ff reconcile merge) or null (a
// plain fast-forward).
async function ghCloseOnMerge(gh, number, { head, commits, hostBranch, via = null }) {
  const lines = commits.map((c) => `- \`${c.short}\` ${c.subject}`);
  const viaLine =
    via === "absorb"
      ? "This boundary first absorbed main into the staging branch (main had moved under the run) — landed via staging absorb."
      : via === "reconcile"
        ? "This boundary landed via the launcher's gated non-ff reconcile merge (read-only merge-tree pre-check; the merged tree passed the suite under a hard bound; hooks active) — no agent session was spent on the divergence."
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

// The pick: lowest-numbered open ready-for-agent issue with no open
// blockers, not tried this invocation, not already on main. Throws on any
// gh failure (a pick failure is fatal — queue state is unknowable); the
// caller stops the invocation non-zero.
export async function pickNext(gh, { repoRoot, tried = new Set() } = {}) {
  const open = (await ghIssueList(gh)).sort((a, b) => a.number - b.number);
  if (open.length === 0) return { picked: false, reason: "queue drained" };
  const landed = landedIssueNumbers(repoRoot);
  let filtered = 0;
  for (const issue of open) {
    if (tried.has(issue.number) || landed.has(issue.number)) {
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

// ---------------------------------------------------------------------------
// per-session prompts — generated host-side, passed inline (the agent never
// sees the queue; {{KEY}} substitution and `!` shell blocks are promptFile
// features and deliberately unused here)
// ---------------------------------------------------------------------------

const SESSION_RULES = [
  "Session contract:",
  "- Work EXACTLY the ticket in this context block. If it turns out unlandable (needs decisions or work only a human can make), commit nothing, print `AFK⏸ #<n> blocked` and post a comment on the ticket explaining what blocks it — the issue stays open and the launcher moves on.",
  "- Explore (issue, comments, AGENTS.md, GLOSSARY.md, docs/agents/), implement small, verify (`npm test` green), then commit on the staging branch with the subject `#<n>: <what changed>` — the launcher derives closure from these subjects.",
  "- You NEVER close the ticket: when your commits land on main at the session boundary, the launcher closes it for you with the merge sha. `gh` is for reading and commenting only — `gh issue close` is forbidden.",
  "- Post the what-was-done/how-to-verify comment on the ticket (`gh issue comment`) before ending. On a terminal failure print `AFK✘ #<n> failed` instead.",
  "- Print `AFK▶ #<n> <title>` (one line, nothing after the title) when you start; print `AFK✔` NEVER — closure is the launcher's, and its boundary banners render the close.",
  "- Bound every probe (`timeout`/`head`); never leave TODOs or commented-out code; do not push, merge to main, or rebase — the boundary sync lands your work.",
].join("\n");

export function buildTicketPrompt({ issue, recentCommits = [] } = {}) {
  const comments = (issue.comments ?? [])
    .map((c) => `- ${c.author ?? "comment"}: ${String(c.body ?? "").trim().slice(0, 2000)}`)
    .join("\n");
  const log = recentCommits.length
    ? recentCommits.map((c) => `- ${c.short} ${c.subject}`).join("\n")
    : "- (none — this session starts from main's tip)";
  return [
    "## AFK session context (generated by the launcher — one ticket per session)",
    "",
    "You are an autonomous coding agent working ONE ticket on branch afk/staging inside an isolated sandbox worktree. The launcher picked this ticket; no other queue entry exists for this session — even if instructions below mention a queue, they predate the one-ticket contract and this context block wins.",
    "",
    `**Ticket #${issue.number}: ${issue.title}**`,
    "",
    String(issue.body ?? "").trim() || "(empty body)",
    comments ? `\n**Ticket comments (oldest first):**\n${comments}` : "",
    "",
    `**Recent afk/staging commits (this invocation's prior sessions):**\n${log}`,
    "",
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

// The repair session for a sync refusal (#267): the absorb recipe (merge
// main INTO the staging branch or rebase it onto main — suite green either
// way), aimed at the refusal just classified. `bugNumber` (a pre-pick guard
// repair) points at the tracked merge-blocked bug; a post-refusal repair has
// no bug yet (it is filed at the exit) and names the refusal kind instead.
// The bug itself is closed by the launcher's sweep when the strand lands —
// never by the session.
export function buildRepairPrompt({ bugNumber = null, refusalKind = null, hostBranch = "main", recentCommits = [] } = {}) {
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
      "You get exactly one repair attempt this invocation — make the staging branch a fast-forward of main with the suite green, then end; the boundary re-verifies and lands.",
    ].join("\n")
  );
}

// The static template: .sandcastle/prompt.md (the repo's durable workflow
// notes) when present, else a compact built-in body. The generated context
// block ALWAYS leads, so a stale or missing template degrades gracefully.
function templateBody(repoRoot, fallback) {
  const path = join(resolve(repoRoot), ".sandcastle", "prompt.md");
  if (existsSync(path)) {
    try {
      const body = readFileSync(path, "utf8").trim();
      if (body) return body;
    } catch {
      // unreadable template → the built-in body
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

// ---------------------------------------------------------------------------
// the errored-turn guard (#18), per session — pi exits 0 even when the final
// model turn errored, so run() would report success for a session that did
// nothing. Inspect the LAST assistant message of the captured session.
// ---------------------------------------------------------------------------

async function finalTurnError(agent, repoRoot, runResult) {
  try {
    const lastIteration = runResult?.iterations?.[runResult.iterations.length - 1];
    const rawSession = lastIteration?.sessionId
      ? await agent?.sessionStorage?.readHostSession?.(repoRoot, lastIteration.sessionId)
      : undefined;
    if (!rawSession) return null;
    const sessionLines = String(rawSession).trimEnd().split("\n");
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
  } catch {
    return null; // the guard must never break a healthy run
  }
  return null;
}

// ---------------------------------------------------------------------------
// the loop
// ---------------------------------------------------------------------------

function parseMaxTickets(v) {
  const n = Number.parseInt(v ?? "", 10);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_MAX_TICKETS;
}

function summaryLine(summary, stopReason, strandedPiece = "") {
  return `AFK queue summary — landed ${summary.landed} · skipped ${summary.skipped} · absorbed ${summary.absorbed} · failed ${summary.failed}${strandedPiece} · stop: ${stopReason}`;
}

// runQueue — the one entry point. Resolves to { exitCode, summary, stopReason }.
//
//   stop "queue drained" / "no unblocked, untried ticket" / "AFK_MAX_TICKETS
//   reached" → exit 0 (natural ends); every fatal end (pick failure, sync
//   refusal with the absorb budget spent, errored final turn, rejected run,
//   absorb failure) → exit 1 with the repair or diagnosis already on stderr.
export async function runQueue({
  repoRoot = resolve(import.meta.dirname, ".."),
  run,
  agent,
  sandbox,
  maxIterations = 20,
  ghToken = "",
  gh = null,
  ghBin = "gh",
  maxTickets = parseMaxTickets(process.env.AFK_MAX_TICKETS),
  promptFileFallback = FALLBACK_BODY,
  suiteGate = null, // #267: passed through to every endOfRunSync (tests inject a fast fake gate)
  out = process.stdout,
  errOut = process.stderr,
} = {}) {
  const root = resolve(repoRoot);
  const ghFn = gh ?? makeGh({ ghToken, repoRoot: root, ghBin });
  const summary = { landed: 0, skipped: 0, absorbed: 0, failed: 0 };
  const tried = new Set();
  let tickets = 0; // picked (ticket + repair) sessions — the cap's unit
  let pendingAbsorb = false;
  let absorbUsed = false;
  let repairExtraUsed = false; // the ONE additional repair attempt this invocation (#267)
  let repairPending = false; // a refusal just scheduled the repair session for the next loop turn
  let repairBugNumber = null; // the pre-pick guard's repair aims at a tracked bug
  let boundaryVia = null; // what the NEXT boundary call may tell the closure hook
  let lastRefusal = null; // { kind, detail } — the exit hook's classification input

  // The one exit path: every stop files/updates the merge-blocked bug when
  // commits are stranded (#267 item 9 — every exit path, never per refusal)
  // and prints the summary with the stranded piece, so a run that strands N
  // commits never reports `failed 0` silently.
  const stop = (stopReason, exitCode) => {
    return (async () => {
      // The exit sweep first (#267 item 12): a strand that landed during THIS
      // invocation closes its merge-blocked bug now, not at the next startup.
      try {
        await sweepMergeBlockedBugs({ gh: ghFn, root, errOut });
      } catch (e) {
        errOut.write(`AFK queue: the exit merge-blocked sweep failed (${e?.message ?? e}) — it retries at the next startup.\n`);
      }
      const st = stagingAhead(root);
      let piece = "";
      if (st.exists && st.count > 0) {
        const filed = await fileOrUpdateMergeBlockedBug({
          gh: ghFn,
          root,
          kind: lastRefusal?.kind ?? "unknown",
          detail: lastRefusal?.detail ?? "(no refusal captured this invocation — the strand predates it)",
          repairFailed: absorbUsed || repairExtraUsed,
          errOut,
        }).catch((e) => {
          errOut.write(`AFK queue: filing the merge-blocked bug failed — ${e?.message ?? e}; the refusal record and the guide remain the floor; filing retries on the next invocation while the commits stay stranded.\n`);
          return null;
        });
        piece = ` · stranded ${st.count} · bug ${filed?.number ? `#${filed.number} ${filed.status}` : "blocked"}`;
      }
      out.write(summaryLine(summary, stopReason, piece) + "\n");
      return { exitCode, summary, stopReason };
    })();
  };

  // Closure derivation — invoked by endOfRunSync on its success paths (the
  // only place the merge result is known). Order-stable, idempotent
  // (already-closed issues are skipped), fail-soft per issue.
  const onLanded = async ({ preMergeHead, head, hostBranch, via: viaParam }) => {
    if (!preMergeHead || !head || preMergeHead === head) return;
    const commits = revListWithSubjects(root, preMergeHead, head);
    for (const n of orderedIssueNumbers(commits)) {
      const state = await ghIssueState(ghFn, n);
      if (state == null) {
        errOut.write(`AFK queue: tracker state for #${n} unavailable — leaving it open for the push straggler check.\n`);
        continue;
      }
      if (state !== "OPEN") continue; // idempotent: already closed, never re-closed
      const via = viaParam === "reconcile" ? "reconcile" : boundaryVia === "absorb" ? "absorb" : null;
      if (await ghCloseOnMerge(ghFn, n, { head, commits, hostBranch, via })) {
        // The closure banner is a RUN MARKER (the decorator's tee chain renders
        // it): stdout, never the sync's stderr diagnostics.
        out.write(`AFK✔ #${n} closed on merge (${head.slice(0, 7)})\n`);
      } else {
        errOut.write(`AFK queue: closing #${n} failed — it stays open; the push straggler check closes it after the next landing.\n`);
      }
    }
  };

  // The sync's shared args — defined here, after onLanded, since it closes
  // over it (suiteGate passes through to every endOfRunSync; tests inject a
  // fast fake gate).
  const syncArgs = { repoRoot: root, onLanded, out: errOut, ...(suiteGate ? { suiteGate } : {}) };

  // Startup: the #267 sweep runs first (a stranded-but-landed merge-blocked
  // bug closes before anything else — a repair session must never be spent
  // on work that already reached main), then a stranded branch absorbs
  // BEFORE any pick; a stale-but-merged branch was already cleaned by
  // stagingStranded.
  try {
    await sweepMergeBlockedBugs({ gh: ghFn, root, errOut });
  } catch (e) {
    errOut.write(`AFK queue: the startup merge-blocked sweep failed (${e?.message ?? e}) — it retries pre-pick; the invocation continues.\n`);
  }
  const startState = stagingStranded(root);
  if (startState.stranded) {
    // #267: try the boundary's sync FIRST — a clean, conflict-free strand
    // (the routine case) reconcile-merges without spending an agent session;
    // only a refusal schedules the absorb session below.
    let startup = null;
    try {
      startup = await endOfRunSync({ ...syncArgs, deleteOnSuccess: true });
    } catch (e) {
      errOut.write(`AFK queue: the startup boundary sync crashed (${e?.message ?? e}) — treating it as a refusal; the exit hook files the merge-blocked bug.\n`);
      lastRefusal = { kind: "unknown", detail: `startup sync crashed: ${e?.message ?? e}` };
    }
    if (startup?.outcome === "synced") {
      summary.landed++;
      errOut.write("AFK queue: the stranded commits landed via the boundary's own sync (fast-forward or gated reconcile merge) — no absorb session needed.\n");
    } else if (startup?.outcome === "refused" || startup === null) {
      if (startup?.outcome === "refused") lastRefusal = { kind: startup.kind ?? "unknown", detail: startup.detail ?? startup.kind };
      pendingAbsorb = true;
      errOut.write(
        `AFK queue: ${STAGING_BRANCH} is stranded and the boundary's own sync refused (${lastRefusal?.kind ?? "unknown"}) — the first session absorbs main into the staging branch (merge or rebase) before any pick.\n`,
      );
    } // nothing-to-sync: the branch is gone or empty — fall through to the pick
  } else if (startState.stale && startState.cleaned) {
    errOut.write(`AFK queue: a stale staging branch (already merged into main) was removed — \`${STAGING_BRANCH}\` is fully on main.\n`);
  }

  try {
    while (true) {
      let mode = "ticket";
      let pick = null;
      let repairBug = null;
      if (repairPending) {
        // A boundary refusal just spent the repair budget on this strand —
        // the next session is the repair session (no pick; the cap bounds
        // ticket sessions, the repair is the refusal's own cost).
        mode = "repair";
        repairPending = false;
        repairBugNumber = null; // post-refusal repairs have no bug yet — it is filed at the exit
      } else if (pendingAbsorb) {
        if (absorbUsed) {
          return stop("absorb failed — the staging branch still refuses to fast-forward; the repair guide is above", 1);
        }
        mode = "absorb";
        absorbUsed = true;
      } else {
        if (maxTickets > 0 && tickets >= maxTickets) {
          return stop(`AFK_MAX_TICKETS reached (${tickets} session${tickets === 1 ? "" : "s"} this invocation)`, 0);
        }
        try {
          pick = await pickNext(ghFn, { repoRoot: root, tried });
        } catch (e) {
          errOut.write(`AFK queue: the pick failed — ${e?.message ?? e}\n`);
          return stop("queue query failed", 1);
        }
        if (!pick.picked) {
          // #267 item 13's guard: a strand with an open, agent-actionable
          // merge-blocked bug gets exactly one repair session per invocation
          // (the bug's counter already shows >= 1 failed attempt) — before
          // any natural end. No pick available → the strand stops the
          // invocation non-zero; the exit hook keeps the bug fresh.
          if (!repairExtraUsed) {
            try {
              const bugs = await findOpenMergeBlockedBugs(ghFn);
              const actionable = bugs.find((b) => !tried.has(b.number) && isAgentActionable(b));
              if (actionable) {
                repairBug = actionable;
                tried.add(actionable.number);
                tickets++;
                mode = "repair";
                repairBugNumber = actionable.number;
                repairExtraUsed = true;
                errOut.write(`AFK queue: no next ticket, but merge-blocked bug #${actionable.number} is open — running ONE repair session for the stranded commits before ending.\n`);
              }
            } catch (e) {
              errOut.write(`AFK queue: the merge-blocked guard could not query the tracker (${e?.message ?? e}) — the invocation ends normally.\n`);
            }
          }
          if (!repairBug) return stop(pick.reason, 0);
        } else {
          tried.add(pick.issue.number);
          tickets++;
        }
      }

      const recent = revListWithSubjects(root, "HEAD", STAGING_BRANCH).slice(-5);
      const prompt =
        mode === "absorb"
          ? buildAbsorbPrompt({ recentCommits: recent }) + "\n\n" + templateBody(root, promptFileFallback)
          : mode === "repair"
            ? buildRepairPrompt({ bugNumber: repairBugNumber, refusalKind: lastRefusal?.kind ?? null, recentCommits: recent }) + "\n\n" + templateBody(root, promptFileFallback)
            : buildTicketPrompt({ issue: pick.issue, recentCommits: recent }) + "\n\n" + templateBody(root, promptFileFallback);

      let runResult = null;
      let rejected = null;
      try {
        runResult = await run({
          agent,
          sandbox,
          maxIterations,
          branchStrategy: { type: "branch", branch: STAGING_BRANCH },
          prompt,
        });
      } catch (err) {
        rejected = err; // run() rejects even after a successful run (upstream #1048)
      }

      if (rejected) {
        errOut.write(`AFK run rejected: ${rejected?.message ?? rejected}\n`);
        lastRefusal = { kind: "unknown", detail: `run rejected: ${rejected?.message ?? rejected}` };
        await endOfRunSync({ ...syncArgs, deleteOnSuccess: false });
        summary.failed++;
        return stop("run rejected", 1);
      }
      const turnError = await finalTurnError(agent, root, runResult);
      if (turnError) {
        errOut.write(`AFK guard: final model turn errored (${turnError}) — exiting 1 after the sync (see #17/#18).\n`);
        lastRefusal = { kind: "unknown", detail: `final model turn errored: ${turnError}` };
        await endOfRunSync({ ...syncArgs, deleteOnSuccess: false });
        summary.failed++;
        return stop("errored final turn", 1);
      }

      // Boundary. Skip invariant first: staging absent or holding nothing
      // ahead of main means the session merged nothing — endOfRunSync is not
      // called, the ticket stays open (the agent's blocked comment), the
      // branch is left as-is for the next session to reuse.
      const aheadCount = gitOut(["rev-list", "--count", `HEAD..${STAGING_BRANCH}`], root);
      if (aheadCount === null || aheadCount === "0") {
        summary.skipped++;
        pendingAbsorb = false; // nothing ahead of main ⇒ nothing is stranded
        continue;
      }

      boundaryVia = mode === "absorb" ? "absorb" : null;
      const sync = await endOfRunSync({ ...syncArgs, deleteOnSuccess: true });
      if (sync.outcome === "synced") {
        if (mode === "absorb") summary.absorbed++;
        else summary.landed++;
        pendingAbsorb = false;
        continue;
      }
      if (sync.outcome === "nothing-to-sync") {
        summary.skipped++;
        continue;
      }
      // refused — classify and route (#267). A clean non-ff already landed
      // above (the boundary's gated reconcile); what remains is a real
      // refusal: a conflict after the ticket session schedules the absorb
      // session; other agent-actionable causes (suite red, hook failure) get
      // exactly one repair session per invocation; environmental causes
      // (preflight, capability, lock — mergeBlockedLabel's ready-for-human
      // class) stop immediately, the exit hook files the bug labeled by
      // cause. The absorb budget is one attempt: a non-ff that still refuses
      // after the absorb session stops non-zero (commits safe on staging).
      lastRefusal = { kind: sync.kind ?? "unknown", detail: sync.detail ?? sync.kind };
      if (sync.kind === "non-ff") {
        if (mode !== "absorb" && !pendingAbsorb) {
          pendingAbsorb = true;
          errOut.write(
            `AFK queue: the boundary refused the fast-forward (the gated reconcile found a conflict) — the next session absorbs main into ${STAGING_BRANCH} (merge or rebase), then the boundary lands.\n`,
          );
          continue;
        }
        summary.failed++;
        return stop(`absorb failed — the staging branch still refuses to fast-forward; the repair guide is above`, 1);
      }
      if (mergeBlockedLabel(sync.kind ?? "unknown") === "ready-for-agent" && !repairExtraUsed) {
        repairExtraUsed = true;
        repairPending = true;
        errOut.write(
          `AFK queue: the boundary refused (${sync.kind ?? "unknown"}) — exactly one repair session is spent on it this invocation; the budget is then spent.\n`,
        );
        continue;
      }
      summary.failed++;
      return stop(`sync refused (${sync.kind ?? "unknown"}) — this session's commits are safe on ${STAGING_BRANCH}; the repair guide is above`, 1);
    }
  } catch (e) {
    // #267 item 9: even a crash files the merge-blocked bug and prints the
    // summary — never a silent strand, never a bare crash exit.
    errOut.write(`AFK queue: the loop crashed — ${e?.stack ?? e?.message ?? e}\n`);
    lastRefusal = { kind: "unknown", detail: `loop crashed: ${e?.message ?? e}` };
    summary.failed++;
    return stop("queue loop crashed", 1);
  }
}
