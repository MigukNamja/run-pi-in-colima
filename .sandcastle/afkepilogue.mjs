import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const EXIT_LANDING_REFUSED = 3;
export const REFUSED_MARKER = "landing-refused.json";
const STAGING = "afk/staging";

function git(args, cwd) {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return null;
  }
}

export function strandTickets(root, branch = STAGING) {
  const tickets = [];
  for (const subject of (git(["log", "--reverse", "--format=%s", `HEAD..${branch}`], root) ?? "").split("\n")) {
    const n = Number(subject.match(/^#(\d+):/)?.[1]);
    if (n && !tickets.includes(n)) tickets.push(n);
  }
  return tickets;
}

export function handoffBody({ kind, detail, repair, tickets }) {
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
  const posted = [];
  for (const n of tickets) {
    if (dry) out.write(`AFK handoff (dry) → #${n}:\n${body}\n`);
    else await gh(["issue", "comment", String(n), "--body", body]);
    posted.push(n);
  }
  return posted;
}

const worktreePaths = (root) => (git(["worktree", "list", "--porcelain"], root) ?? "").split("\n").filter((l) => l.startsWith("worktree ")).map((l) => l.slice("worktree ".length));

const isDirty = (path) => existsSync(path) && statSync(path).isDirectory() && (git(["status", "--porcelain", "--untracked-files=no"], path) ?? "").trim() !== "";

function stashOne(path, session, errOut) {
  if (git(["stash", "push", "-m", `pre-${session} stray tracked edits — not this session's ticket`], path) === null) {
    errOut.write(`AFK epilogue: stashing the tracked edits left in ${path} failed — they stay in the tree, and the end-of-run sync refuses a dirty one; stash or commit them by hand before the next launch.\n`);
    return path;
  }
  errOut.write(`AFK epilogue: stashed tracked edits left in ${path} (pre-${session}).\n`);
  return path;
}

export const stashStrays = (root, session, errOut) => worktreePaths(root).filter(isDirty).map((p) => stashOne(p, session, errOut));

function writeMarker(root, record) {
  const dir = join(root, ".sandcastle");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, REFUSED_MARKER), `${JSON.stringify(record)}\n`);
}

export async function runEpilogue({ gh, root, refusal, exitCode, out, errOut, dry = process.env.AFK_EPILOGUE_DRY === "1", session = new Date().toISOString().replace(/[-:.]/g, "").slice(0, 15) }) {
  stashStrays(root, session, errOut);
  rmSync(join(root, ".sandcastle", REFUSED_MARKER), { force: true });
  if (refusal?.kind !== "untraceable") return exitCode;
  const tickets = strandTickets(root);
  if (!tickets.length) return exitCode;
  const body = handoffBody({ kind: refusal.kind, detail: refusal.detail, repair: refusal.repair, tickets });
  try {
    await postHandoff({ gh, tickets, body, dry, out });
  } catch (e) {
    errOut.write(`AFK epilogue: posting the ready-for-human handoff failed (${e?.message ?? e}); the marker and SUMMARY line remain.\n`);
  }
  writeMarker(root, { kind: refusal.kind, tickets, detail: String(refusal.detail ?? "") });
  return exitCode === 0 ? EXIT_LANDING_REFUSED : exitCode;
}
