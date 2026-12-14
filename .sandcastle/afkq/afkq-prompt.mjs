import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { REPAIR_BUDGET } from "../afkparked-lib.mjs";
import { STAGING_BRANCH } from "../afksync.mjs";
import { isWatchdogKill } from "../watchdogcapture.mjs";

const BLOCKED_NOTE_RULE = "write the explanation to the outbox note — it MUST carry a `Why:` line (one plain sentence) and a `Next steps:` line followed by a numbered list of at most 3 concrete steps for the human (the file to edit, the command to run, the decision to make); the launcher turns them into the handoff comment and relabels the ticket `ready-for-human`";

const HUMAN_ONLY_RULE = "- The human-only image path set (`.github/scripts/human-only-paths.json`) is mounted read-only here: an edit, a new file inside a declared directory, a delete, or a rename into, out of or between declared paths fails with a read-only/busy error. That wall IS the ticket being blocked — " + BLOCKED_NOTE_RULE + " — print `AFK⏸ #<n> blocked`, then print `<promise>COMPLETE</promise>` on its own line and stop. It is never a wall to work around: no `--no-verify`, no git-index surgery, no rename around it.";

const DEPENDENCY_RULE = "- If the ticket needs a package that is not installed, stop: comment on the ticket naming the package (the outbox note carries the comment) and relabel it `ready-for-human` by blocking as above. Never install it and never edit the manifest or lockfile — a needed dependency is its own `ready-for-human` install ticket.";

const IMAGE_PATHS_RULE = "- The image path set (`.github/scripts/human-only-paths.json`) is writable here: editing it is allowed, and a landed edit triggers an automatic host docker build as root at the next launch, so the launcher records every image path a landing changes in the night report and on the ticket. Keep such edits minimal, and keep the image smoke battery, the pin tests and the golden fixtures green.";

export const SESSION_RULES = [
  "Session contract:",
  "- The ticket body and its comments are already embedded above; `gh` has no credential inside this sandbox, so never run it. Read the source files and the repo conventions in `AGENTS.md`, `GLOSSARY.md` and `docs/agents/` instead.",
  "- Work EXACTLY the ticket in this context block. If it is unlandable (needs decisions or work only a human can make), commit nothing, " + BLOCKED_NOTE_RULE + " — print `AFK⏸ #<n> blocked`, then print `<promise>COMPLETE</promise>` on its own line and stop — the issue stays open and the launcher moves on only once the session ends, and printing the completion signal is what ends it.",
  HUMAN_ONLY_RULE,
  DEPENDENCY_RULE,
  "- Implement small, then verify on the ladder — in order, every rung green before the next:",
  "  - rung 1 — the ticket's own tests: a change to a surface adds or updates its test, so run the tests of every surface you touched before you commit. Stated, not enforced: there is no test-file→surface map, so no gate or report line claims it as verified — the prompt states it, the session honours it, and the outbox note never grades it.",
  "  - rung 2 — `npm run verify` — the change-scoped mirror: the map in `domains.json` picks the touched domains from your diff (a path no domain owns fails the run — never scope by hand) and it runs their suites plus the always-run cross-domain contract group (~37 s measured for three domains plus the contract group).",
  "  - gate — after committing, `npm run gate` (3.8 s measured), with the shape-gate duty below.",
  "  Whole-tree runs (`--all`, the landing form) belong to the invocation — the launch-end baseline and the boundary's landing gates — never a per-ticket step.",
  "- Commit on the staging branch with the subject `#<n>: <what changed>` — the launcher derives closure from these subjects. If `node_modules` is absent, read `/home/agent/outbox/setup-status.txt` for the provisioning outcome — a missing dependency tree is the environment, not your commit.",
  "- Before committing, review your own work: call the `code-review` skill with the `Review base: <sha>` commit sha printed above as its range and this ticket's text as the spec — never a branch or tag name. Run it after the shape-gate output so the stream is not silent while its subagents work, fix what it finds, and record one line in the outbox note: `review: <n> findings, fixed <m>` or `review: unavailable — <why>`. No ticket is exempt: a pure relocation or a small diff still gets the call, and reading the diff yourself, an inline review or a subagent of your own is not the call — call the skill and follow it. `unavailable` is only for a call that returned an error (quote the error); an unreviewed commit is rejected and the whole ticket is redone.",
  "- After committing, run the boundary's shape gate — `VERIFY_BASE=$(git merge-base main afk/staging) VERIFY_HEAD=afk/staging bash .github/scripts/verify-local.sh --only health --strict` — and keep committing fixes until it exits 0; record its verdict (green, or the finding) in the outbox note. The boundary re-runs this same check before landing, and a red verdict strands the whole branch on `afk/staging`.",
  "- You NEVER close the ticket: when your commits land on main at the session boundary, the launcher closes it for you with the merge sha. `gh issue close` is forbidden.",
  "- Before ending, write the what-was-done/how-to-verify note to `/home/agent/outbox/<n>.md` (plain Markdown; `<n>` is the ticket number). The launcher posts it as the ticket comment host-side. On a terminal failure write the failure reason to the same note and print `AFK✘ #<n> failed`, then print `<promise>COMPLETE</promise>` on its own line and stop.",
  "- Print `AFK▶ #<n> <title>` (one line, nothing after the title) when you start; print `AFK✔` NEVER — closure is the launcher's, and its boundary banners render the close.",
  "- Bound every command by runtime, not shape (the bare follower — `tail -f`, `watch`, a never-closing pipe — stays forbidden under `timeout`/`head`): the runner rejects the session after 600s with no line from your stream, and its idle warnings are the human console's, never yours, so anything that may run longer than ~5 minutes runs in the background writing to a file and is checked with bounded `tail -n`/`grep` polls while you do other work — a `timeout` around the whole batch only truncates the result into data that looks real.",
  "- Never leave TODOs or commented-out code; do not push, merge to main, or rebase — the boundary sync lands your work.",
].join("\n");

export function sessionRules(humanOnly) {
  assert(typeof humanOnly === "boolean", `the prompt tells the session whether the image path set is a read-only wall (${humanOnly}) or writable work it may land`);
  const rules = humanOnly ? SESSION_RULES : SESSION_RULES.replace(HUMAN_ONLY_RULE, IMAGE_PATHS_RULE);
  assert(rules.includes("- Implement small, then verify on the ladder"), `both readings of the prompt carry the verification ladder (${rules.length} chars of rules); the swap only touches the image-path rule`);
  return rules;
}

export function previousAttemptLines(note) {
  assert(note === null || note === undefined || typeof note === "object", `the record of the previous attempt arrived as ${JSON.stringify(note)}, and with none the prompt carries no retry line at all`);
  if (!note) return [];
  assert(Number.isInteger(note.ticket) || typeof note.ticket === "string", `the retry line names ticket #${note.ticket}, attempt ${note.attempt} of ${note.attempts}, so the session knows which work already ran`);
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

export function buildTicketPrompt({ issue, recentCommits = [], previousAttempt = null, reviewBase = "unavailable", humanOnly = true } = {}) {
  assert(Number.isInteger(issue?.number), `the session's context block is built for ticket #${issue?.number}, and it is the only entry this session may work`);
  assert(typeof previousAttempt !== "string", `the record of a previous attempt on this ticket arrived as ${JSON.stringify(previousAttempt)}, and a retry line is built from a record or from none`);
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
    sessionRules(humanOnly),
  ]
    .filter((l) => l !== "")
    .join("\n");
}

export function buildAbsorbPrompt({ hostBranch = "main", recentCommits = [] } = {}) {
  assert(typeof hostBranch === "string" && hostBranch !== "", `the absorb session makes ${JSON.stringify(STAGING_BRANCH)} a fast-forward of ${JSON.stringify(hostBranch)} again`);
  assert(Array.isArray(recentCommits), `the absorb prompt also lists the ${recentCommits?.length} commit(s) already on the staging branch`);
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

const REFUSAL_REPAIR_MAX = 3000;
const REFUSAL_OUTPUT_MAX = 4000;
const REFUSAL_OUTPUT_LINES = 40;
const REFUSAL_FAILING_MAX = 6000;

export function boundedRefusalText(raw, { max, lines = 0 }) {
  assert(Number.isInteger(max) && max > 0, `the refusal is carried into a prompt under a ${JSON.stringify(max)}-char bound, and an unbounded one crowds the session's own context out`);
  const clean = String(raw ?? "")
    .replace(/\u001b\[[0-9;]*[A-Za-z]/g, "")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "")
    .trim();
  const tail = lines > 0 ? clean.split("\n").slice(-lines).join("\n") : clean;
  const bounded = tail.length > max ? tail.slice(tail.length - max) : tail;
  assert(bounded.length <= max, `the refusal the repair session reads is ${bounded.length} chars against the ${max}-char bound it was handed`);
  return bounded;
}

export function refusalCarry(sync) {
  assert(sync === null || sync === undefined || typeof sync === "object", `the refusal the repair session reads arrived as ${JSON.stringify(sync?.kind)}, and it is the whole task when there is one`);
  const repair = boundedRefusalText(sync?.repair, { max: REFUSAL_REPAIR_MAX });
  const output = boundedRefusalText(sync?.mergeErr, { max: REFUSAL_OUTPUT_MAX, lines: REFUSAL_OUTPUT_LINES });
  const failing = boundedRefusalText(sync?.failing, { max: REFUSAL_FAILING_MAX });
  const carry = { ...(repair ? { repair } : {}), ...(failing ? { failing } : {}), ...(output ? { output } : {}) };
  assert(Object.keys(carry).length <= 3, `the repair session carries ${JSON.stringify(Object.keys(carry))} of the boundary's refusal, each already bounded, and nothing else of the log`);
  return carry;
}

export function hasRepairText(refusal) {
  assert(refusal === null || refusal === undefined || typeof refusal === "object", `the launcher asks whether the refusal ${JSON.stringify(refusal?.kind)} carries repair text before it builds a repair prompt out of it`);
  const text = refusal?.repair;
  assert(text === undefined || text === null || typeof text === "string", `the refusal's repair arrived as ${JSON.stringify(text)}, and only a string is repair the session can act on`);
  return Boolean(text);
}

function buildRefusalRepairPrompt({ refusal, recentCommits }) {
  assert(refusal && typeof refusal === "object", `the repair session's whole task is the boundary's refusal (${JSON.stringify(refusal?.kind)}), never a re-run of the work it refused`);
  assert(Array.isArray(recentCommits), `the repair prompt also names the ${recentCommits?.length} commit(s) stranded on the staging branch`);
  const log = recentCommits.length ? recentCommits.map((c) => `- ${c.short} ${c.subject}`).join("\n") : "- (none)";
  return [
    "## AFK repair session (generated by the launcher — no ticket is assigned)",
    "",
    `The boundary refused to land \`${STAGING_BRANCH}\` (refusal kind: ${refusal.kind}). \`${STAGING_BRANCH}\` is already a fast-forward of the host branch and the suite is green: merging main or re-running \`npm test\` repairs nothing. The refusal below is the whole task.`,
    "",
    `**Refusal:** ${refusal.detail ?? refusal.kind}`,
    "",
    `**What the boundary says to repair:** ${refusal.repair}`,
    refusal.failing ? `\n**Failing steps' own output (from the gate log, which this sandbox cannot read):**\n\`\`\`\n${refusal.failing}\n\`\`\`` : "",
    refusal.output ? `\n**Captured output (tail):**\n\`\`\`\n${refusal.output}\n\`\`\`` : "",
    "",
    `Do that repair now — for a coverage refusal write the test that executes the named lines, for a suite or shape refusal fix the failing check — and commit it on \`${STAGING_BRANCH}\` with the subject \`#<n>: <what changed>\`, where \`#<n>\` is the ticket the stranded commits below belong to. Never push, never force, never rewrite the host branch. Then run the check the refusal names. Once that check passes and the repair is committed, print \`<promise>COMPLETE</promise>\` on its own line and stop — printing it is what ends the session, and a session that does not print it is re-run until the iteration cap with nothing left to do. If the repair is already committed on \`${STAGING_BRANCH}\` and the named check passes, make no new commit and print it at once. The boundary then re-verifies and lands.`,
    "",
    "This session references no ticket number: print no AFK▶/AFK⏸/AFK✘ markers, never comment or close an issue.",
    "",
    `**Recent afk/staging commits:**\n${log}`,
  ]
    .filter((l) => l !== "")
    .join("\n");
}

export function buildRepairPrompt({ bugNumber = null, refusalKind = null, refusal = null, hostBranch = "main", recentCommits = [] } = {}) {
  assert(Array.isArray(recentCommits), `the repair session is handed the ${recentCommits?.length} commit(s) already on the staging branch`);
  assert(bugNumber === null || bugNumber === undefined || Number.isInteger(bugNumber), `the repair aims at merge-blocked bug #${bugNumber} when there is one, and at the boundary's sync refusal when there is not`);
  const budget = `You get at most ${REPAIR_BUDGET} repair attempts this strand, this one included`;
  if (bugNumber == null && hasRepairText(refusal)) {
    return buildRefusalRepairPrompt({ refusal, recentCommits }) + `\n\n${budget}.`;
  }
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
    [aim, `${budget} — make the staging branch a fast-forward of main with the suite green, then end; the boundary re-verifies and lands.`].join("\n")
  );
}

export function templateBody(repoRoot, fallback) {
  assert(typeof repoRoot === "string" && repoRoot !== "", `the prompt template is read from ${JSON.stringify(join(resolve(repoRoot), ".sandcastle", "prompt.md"))}, and a tree with none runs the launcher's own rules`);
  assert(typeof fallback === "string", `with no template on disk the session runs ${JSON.stringify(String(fallback).slice(0, 40))}, never an empty prompt`);
  const path = join(resolve(repoRoot), ".sandcastle", "prompt.md");
  if (existsSync(path)) {
    try {
      const body = readFileSync(path, "utf8").trim();
      if (body) return body;
    } catch (e) {
      if (!["ENOENT", "EISDIR", "EACCES"].includes(e?.code)) throw e;
    }
  }
  return fallback;
}
