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
//     NEXT session an absorb session: merge main INTO afk/staging in the
//     sandbox, retest, commit; the following boundary is then
//     fast-forwardable by construction and closes the absorbed tickets
//     ("landed via staging absorb"). One absorb attempt per invocation; an
//     absorb that still refuses stops the invocation non-zero.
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
// landed/skipped/absorbed/failed summary.
//
// Plain ESM, zero dependencies: imported by main.mts (through tsx) and by
// test/afkqueue.test.mjs (bare node) alike; run() and the sandbox arrive
// injected so this module never imports the runner package.

import { execFile, execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { endOfRunSync, STAGING_BRANCH } from "./afksync.mjs";

const GH_TIMEOUT_MS = 30_000; // bounded per call, watchdog-style — a hung gh degrades, never hangs
const DEFAULT_MAX_TICKETS = 10; // AFK_MAX_TICKETS; 0 = unlimited
const SUBJECT_SCAN_LIMIT = 500; // one capped subject scan per pick cycle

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
  const raw = await gh(["issue", "list", "--state", "open", "--label", "ready-for-agent", "--limit", "100", "--json", "number,title"]);
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new Error("gh issue list did not return a JSON array");
  return parsed;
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
    return null; // fail-soft: the closure path degrades to the straggler check
  }
}

// Closure = one `gh issue close --comment`: the comment names the merge sha
// and the synced commits, then the close. Returns false on any failure
// (fail-soft — the issue stays open for the straggler check).
async function ghCloseOnMerge(gh, number, { head, commits, hostBranch, absorbed }) {
  const lines = commits.map((c) => `- \`${c.short}\` ${c.subject}`);
  const body = [
    `Landed on main in ${head} — the launcher's boundary sync fast-forwarded ${commits.length} commit${commits.length === 1 ? "" : "s"} from \`${STAGING_BRANCH}\` to \`${hostBranch}\`.`,
    absorbed
      ? "This boundary first absorbed main into the staging branch (main had moved under the run) — landed via staging absorb."
      : "",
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
    "1. `git merge " + hostBranch + "` inside this worktree; resolve any conflicts by hand.",
    "2. Run the test suite (`npm test`) — it must be green.",
    "3. Commit the merge (never push, rebase, or force).",
    "4. End the session. The launcher's boundary sync then fast-forwards and closes the tickets the merged work belongs to.",
    "",
    "This session references no ticket number: print no AFK▶/AFK⏸/AFK✘ markers and do not touch any issue.",
    "",
    `**Recent afk/staging commits:**\n${log}`,
  ].join("\n");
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

function summaryLine(summary, stopReason) {
  return `AFK queue summary — landed ${summary.landed} · skipped ${summary.skipped} · absorbed ${summary.absorbed} · failed ${summary.failed} · stop: ${stopReason}`;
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
  out = process.stdout,
  errOut = process.stderr,
} = {}) {
  const root = resolve(repoRoot);
  const ghFn = gh ?? makeGh({ ghToken, repoRoot: root, ghBin });
  const summary = { landed: 0, skipped: 0, absorbed: 0, failed: 0 };
  const tried = new Set();
  let tickets = 0; // picked (ticket) sessions — the cap's unit
  let pendingAbsorb = false;
  let absorbUsed = false;
  let boundaryAbsorb = false; // what the NEXT boundary call is allowed to tell the closure hook

  const stop = (stopReason, exitCode) => {
    out.write(summaryLine(summary, stopReason) + "\n");
    return { exitCode, summary, stopReason };
  };

  // Closure derivation — invoked by endOfRunSync on its success paths (the
  // only place the merge result is known). Order-stable, idempotent
  // (already-closed issues are skipped), fail-soft per issue.
  const onLanded = async ({ preMergeHead, head, hostBranch }) => {
    if (!preMergeHead || !head || preMergeHead === head) return;
    const commits = revListWithSubjects(root, preMergeHead, head);
    for (const n of orderedIssueNumbers(commits)) {
      const state = await ghIssueState(ghFn, n);
      if (state == null) {
        errOut.write(`AFK queue: tracker state for #${n} unavailable — leaving it open for the push straggler check.\n`);
        continue;
      }
      if (state !== "OPEN") continue; // idempotent: already closed, never re-closed
      if (await ghCloseOnMerge(ghFn, n, { head, commits, hostBranch, absorbed: boundaryAbsorb })) {
        // The closure banner is a RUN MARKER (the decorator's tee chain renders
        // it): stdout, never the sync's stderr diagnostics.
        out.write(`AFK✔ #${n} closed on merge (${head.slice(0, 7)})\n`);
      } else {
        errOut.write(`AFK queue: closing #${n} failed — it stays open; the push straggler check closes it after the next landing.\n`);
      }
    }
  };

  // Startup: a stranded branch absorbs BEFORE any pick; a stale-but-merged
  // branch was already cleaned by stagingStranded.
  const startState = stagingStranded(root);
  if (startState.stranded) {
    pendingAbsorb = true;
    errOut.write(
      `AFK queue: ${STAGING_BRANCH} is stranded (its tip is not an ancestor of main — a previous boundary refused). The first session absorbs main into the staging branch before any pick.\n`,
    );
  } else if (startState.stale && startState.cleaned) {
    errOut.write(`AFK queue: a stale staging branch (already merged into main) was removed — \`${STAGING_BRANCH}\` is fully on main.\n`);
  }

  while (true) {
    let mode = "ticket";
    let pick = null;
    if (pendingAbsorb) {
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
      if (!pick.picked) return stop(pick.reason, 0);
      tried.add(pick.issue.number);
      tickets++;
    }

    const recent = revListWithSubjects(root, "HEAD", STAGING_BRANCH).slice(-5);
    const prompt =
      mode === "absorb"
        ? buildAbsorbPrompt({ recentCommits: recent }) + "\n\n" + templateBody(root, promptFileFallback)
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
      await endOfRunSync({ repoRoot: root, deleteOnSuccess: false, onLanded, out: errOut });
      summary.failed++;
      return stop("run rejected", 1);
    }
    const turnError = await finalTurnError(agent, root, runResult);
    if (turnError) {
      errOut.write(`AFK guard: final model turn errored (${turnError}) — exiting 1 after the sync (see #17/#18).\n`);
      await endOfRunSync({ repoRoot: root, deleteOnSuccess: false, onLanded, out: errOut });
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

    boundaryAbsorb = mode === "absorb";
    const sync = await endOfRunSync({ repoRoot: root, deleteOnSuccess: true, onLanded, out: errOut });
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
    // refused
    if (sync.kind === "non-ff" && !pendingAbsorb) {
      pendingAbsorb = true;
      errOut.write(
        `AFK queue: the boundary refused (main moved under the run) — the next session absorbs main into ${STAGING_BRANCH}, then the boundary lands.\n`,
      );
      continue;
    }
    summary.failed++;
    return stop(`sync refused (${sync.kind ?? "unknown"}) — this session's commits are safe on ${STAGING_BRANCH}; the repair guide is above`, 1);
  }
}
