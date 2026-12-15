import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afkKnobs } from "./afkq/afkq-settings.mjs";

export const EXIT_LANDING_REFUSED = 3;
export const REFUSED_MARKER = "landing-refused.json";
const STAGING = "afk/staging";

function git(args, cwd) {
  assert(Array.isArray(args) && args.every((a) => typeof a === "string"), `git runs ${JSON.stringify(args)} in the tree the epilogue cleans, and an argv holding a non-string answers git's usage instead of that tree's state, which reads back as a refusal to report on`);
  assert(typeof cwd === "string" && cwd.length > 0, `git runs in ${JSON.stringify(cwd)}, and an empty cwd runs it in the process cwd — a tree other than the one whose stray edits the epilogue stashes`);
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return null;
  }
}

export function strandTickets(root, branch = STAGING) {
  assert(typeof root === "string" && root.length > 0, `strandTickets reads the subjects of the commits HEAD..${branch} carries in a tree path, handed ${JSON.stringify(root)}, and an empty root logs a repository other than this one, whose ticket numbers the handoff would then close`);
  assert(typeof branch === "string" && branch.length > 0, `strandTickets reads the commits HEAD..${JSON.stringify(branch)} carries, and an empty branch logs every commit the repository has, so the handoff names tickets this run never touched`);
  const tickets = [];
  for (const subject of (git(["log", "--reverse", "--format=%s", `HEAD..${branch}`], root) ?? "").split("\n")) {
    const n = Number(subject.match(/^#(\d+):/)?.[1]);
    if (n && !tickets.includes(n)) tickets.push(n);
  }
  return tickets;
}

export function handoffBody({ kind, detail, repair, tickets }) {
  assert(typeof kind === "string" && kind.length > 0, `handoffBody tells the human the landing was refused with kind \`${JSON.stringify(kind)}\`, and a blank kind leaves them to work out which refusal to act on`);
  assert(Array.isArray(tickets) && tickets.length > 0, `handoffBody lists the strand's tickets (${JSON.stringify(tickets)}) as the ones that stay open, and an empty list tells them to close nothing while commits sit on the staging branch`);
  return [
    `AFK run ended ready-for-human: the landing was refused (kind \`${kind}\`) and nothing reached main. This strand carries ${tickets.map((n) => `#${n}`).join(", ")}; they stay open on \`${STAGING}\`.`,
    "",
    "Refusal detail:",
    "",
    `> ${String(detail ?? "").trim().replace(/\n/g, "\n> ")}`,
    ...(repair ? ["", `Consequence: ${repair}`] : []),
    "",
    "Handoff (2 steps, about 1 minute):",
    "",
    `1. Preconditions: repo root, clean tracked tree, \`git\` only. Run \`bash bin/lib/afksync.sh --preflight\`, then merge \`${STAGING}\` into main yourself (a human's merge never meets the launcher-only coverage gate).`,
    `2. Push main and delete \`${STAGING}\`; close the tickets above with the landing sha (\`git log -1\`).`,
  ].join("\n");
}

export async function postHandoff({ gh, tickets, body, dry = false, out }) {
  assert(Array.isArray(tickets) && tickets.length > 0, `postHandoff comments on ${JSON.stringify(tickets)}, and it returns what it posted — an empty list posts nothing and reports success for a handoff nobody received`);
  assert(typeof body === "string" && body.length > 0, `postHandoff puts ${JSON.stringify(body)} on those tickets, and an empty comment closes nothing: the refusal detail and the two steps are the whole handoff`);
  const posted = [];
  for (const n of tickets) {
    if (dry) out.write(`AFK handoff (dry) → #${n}:\n${body}\n`);
    else await gh(["issue", "comment", String(n), "--body", body]);
    posted.push(n);
  }
  return posted;
}

const worktreePaths = (root) => {
  assert(typeof root === "string" && root.length > 0, `worktreePaths lists the trees under a tree path, handed ${JSON.stringify(root)}, and an empty root lists the process cwd's — a tree this run was never told about, whose stray edits the epilogue would stash unasked`);
  const paths = (git(["worktree", "list", "--porcelain"], root) ?? "").split("\n").filter((l) => l.startsWith("worktree ")).map((l) => l.slice("worktree ".length));
  assert(paths.every((p) => p.length > 0), `worktreePaths hands the epilogue ${paths.length} tree path(s) to inspect for stray edits, cut from git's own "worktree " prefix, and a path cut shorter than that prefix is empty, so the epilogue asks git for their status in the process cwd`);
  return paths;
};

const isDirty = (path) => {
  assert(typeof path === "string" && path.length > 0, `isDirty asks git whether ${JSON.stringify(path)} holds stray tracked edits, and an empty path asks it in the process cwd — a tree this run was never told about`);
  if (!existsSync(path)) return false;
  if (!statSync(path).isDirectory()) return false;
  const status = git(["status", "--porcelain", "--untracked-files=no"], path) ?? "";
  assert(!status.split("\n").some((l) => l.startsWith("??")), `isDirty reads git's answer ${JSON.stringify(status)} for ${path} as stray tracked edits, and a line beginning "??" means the untracked-file filter was lost, so scratch this repo exempts gets stashed away`);
  return status.trim() !== "";
};

function stashOne(path, session, errOut) {
  assert(typeof session === "string" && session.length > 0, `stashOne tags the stash pre-${JSON.stringify(session)}, and the tag is how the human tells which run left tracked edits in that tree from a git stash list`);
  assert(typeof errOut?.write === "function", `stashOne reports the stash outcome to ${typeof errOut?.write}, on the failure line that names the tree the end-of-run sync will refuse`);
  if (git(["stash", "push", "-m", `pre-${session} stray tracked edits — not this session's ticket`], path) === null) {
    errOut.write(`AFK epilogue: stashing the tracked edits left in ${path} failed — they stay in the tree, and the end-of-run sync refuses a dirty one; stash or commit them by hand before the next launch.\n`);
    return path;
  }
  errOut.write(`AFK epilogue: stashed tracked edits left in ${path} (pre-${session}).\n`);
  return path;
}

export const stashStrays = (root, session, errOut) => {
  assert(typeof session === "string" && session.length > 0, `stashStrays tags every stash it leaves pre-${JSON.stringify(session)}, and an empty tag leaves the human unable to tell which run stranded the edits`);
  assert(typeof errOut?.write === "function", `stashStrays hands ${typeof errOut?.write} to each stash it makes, and the report is the only record of a tree left dirty when a stash fails midway`);
  return worktreePaths(root).filter(isDirty).map((p) => stashOne(p, session, errOut));
};

function writeMarker(root, record) {
  assert(record !== null && typeof record === "object", `writeMarker stores ${JSON.stringify(record)} for the next run to read, and a non-object writes null into the marker it exists to leave behind`);
  assert(typeof root === "string" && root.length > 0, `writeMarker puts the refused-landing marker under ${JSON.stringify(root)}, and an empty root resolves it against the process's working directory — a different tree than the one being landed`);
  const dir = join(root, ".sandcastle");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, REFUSED_MARKER), `${JSON.stringify(record)}\n`);
}

export function epilogueDry({ dry, knobs, errOut }) {
  assert(knobs !== null && typeof knobs === "object", `epilogueDry decides the end-of-run handoff off ${typeof knobs}; the knobs record is what says whether it is posted or printed, and the caller reads the knob in this process`);
  assert(dry === undefined || typeof dry === "boolean", `epilogueDry was handed a caller's dry of ${JSON.stringify(dry)}; a caller either says true or false or leaves the knob to answer`);
  if (dry !== undefined) return dry;
  if (knobs.epilogueDry.warning) errOut.write(`${knobs.epilogueDry.warning}\n`);
  return knobs.epilogueDry.on;
}

export async function runEpilogue({ gh, root, refusal, exitCode, out, errOut, knobs = afkKnobs(), dry = undefined, session = new Date().toISOString().replace(/[-:.]/g, "").slice(0, 15) }) {
  assert(Number.isInteger(exitCode), `runEpilogue returns ${JSON.stringify(exitCode)} for the launcher to exit on, and a non-integer reads as success after a refused landing`);
  assert(typeof errOut?.write === "function", `runEpilogue reports a failed handoff post to ${typeof errOut?.write}, and that line is all that remains when the marker and SUMMARY line are all the human gets`);
  stashStrays(root, session, errOut);
  rmSync(join(root, ".sandcastle", REFUSED_MARKER), { force: true });
  if (refusal?.kind !== "untraceable") return exitCode;
  const tickets = strandTickets(root);
  if (!tickets.length) return exitCode;
  try {
    const dryRun = epilogueDry({ dry, knobs, errOut });
    const body = handoffBody({ kind: refusal.kind, detail: refusal.detail, repair: refusal.repair, tickets });
    await postHandoff({ gh, tickets, body, dry: dryRun, out });
  } catch (e) {
    errOut.write(`AFK epilogue: posting the ready-for-human handoff failed (${e?.message ?? e}); the marker and SUMMARY line remain.\n`);
  }
  writeMarker(root, { kind: refusal.kind, tickets, detail: String(refusal.detail ?? "") });
  return exitCode === 0 ? EXIT_LANDING_REFUSED : exitCode;
}
