import { execFileSync } from "node:child_process";
import { STAGING_BRANCH } from "./afksync.mjs";

function gitOut(args, root) {
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}

const REFUSAL_PATH_LINE = /^\s*path:\s*(\S+)\s*$/gm;
const PATH_TOKEN = "[.\\w-]+(?:/[.\\w-]+)*";
const REFUSAL_PATH_LIST = new RegExp(`(?:^|\\s)(?:unmeasured|untraceable):[ \\t]*(${PATH_TOKEN}(?:,[ \\t]*${PATH_TOKEN})*)`, "gm");
const REFUSAL_FILE_LINE = /\b([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+):\d+\b/g;

export function refusalNamedPaths(detail) {
  const text = String(detail ?? "");
  const paths = new Set();
  for (const m of text.matchAll(REFUSAL_PATH_LINE)) paths.add(m[1]);
  for (const m of text.matchAll(REFUSAL_PATH_LIST)) {
    for (const raw of m[1].split(",")) {
      const p = raw.trim();
      if (p) paths.add(p);
    }
  }
  for (const m of text.matchAll(REFUSAL_FILE_LINE)) paths.add(m[1]);
  return [...paths];
}

function changedNames(root, base, head) {
  if (!base || !head) return null;
  const out = gitOut(["diff", "--name-only", `${base}..${head}`], root);
  if (out === null) return null;
  return out.split("\n").map((line) => line.trim()).filter(Boolean);
}

function nameSet(root, base, head) {
  const files = changedNames(root, base, head);
  return files === null ? null : new Set(files);
}

function sessionNameSet(root, startTip, tip) {
  const base = startTip ?? (tip ? gitOut(["merge-base", "HEAD", tip], root) : null);
  return nameSet(root, base, tip);
}

function inheritNameSet(root, startTip) {
  const base = gitOut(["merge-base", "HEAD", startTip], root);
  return nameSet(root, base, startTip);
}

function blameVerdict(named, own, ambiguous) {
  if (named.length === 0 || ambiguous.length > 0) return "unattributed";
  return own.length > 0 ? "own" : "inherited";
}

export function refusalBlame({ root, startTip, refusal }) {
  const named = refusalNamedPaths(refusal?.detail);
  const tip = gitOut(["rev-parse", "--verify", "--quiet", STAGING_BRANCH], root);
  const session = sessionNameSet(root, startTip, tip);
  const inherited = startTip ? inheritNameSet(root, startTip) : new Set();
  if (session === null || inherited === null) return { verdict: "unattributed", named, own: [], ambiguous: [], sessionCount: session?.size ?? 0 };
  const own = named.filter((p) => session.has(p) && !inherited.has(p));
  const ambiguous = named.filter((p) => session.has(p) && inherited.has(p));
  return { verdict: blameVerdict(named, own, ambiguous), named, own, ambiguous, sessionCount: session.size };
}

export function refusalAttributionText(kind, blame) {
  if (blame.verdict === "own") return `sync refused (${kind}) — this session's commits cannot land`;
  if (blame.verdict === "inherited") return `sync refused (${kind}) — the branch could not land before this session; it is not this session's refusal`;
  return `sync refused (${kind}) — the refusal cannot be attributed to this session; the strand is kept and the repair guide is above`;
}

export function forbiddenWorkWarning(ownPaths) {
  return `AFK queue: this session's own commits touch the refused path(s): ${ownPaths.join(", ")} — evidence, not blame.\n`;
}

export const ENV_BREAKER_STREAK = 3;
export const ENV_BREAKER_MIN_TICKETS = 2;

export function rejectionSignature(detail) {
  return String(detail ?? "")
    .split("\n")[0]
    .replace(/#?\d+/g, "N")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}

export function noteRejectionSignature(state, action, detail) {
  if (action.mode !== "ticket") return null;
  const ticket = action.pick.issue.number;
  const signature = rejectionSignature(detail);
  const run = state.envStreak;
  if (run && run.signature === signature) {
    run.count++;
    run.tickets.add(ticket);
  } else {
    state.envStreak = { signature, count: 1, tickets: new Set([ticket]) };
  }
  const { count, tickets } = state.envStreak;
  if (count < ENV_BREAKER_STREAK || tickets.size < ENV_BREAKER_MIN_TICKETS) return null;
  return {
    next: "stop",
    stopReason: `${count} sessions in a row across ${tickets.size} tickets failed the same way with no landing — the environment is rejecting every session: ${signature}`,
    exitCode: 1,
  };
}

const REJECTION_MESSAGE_MAX = 240;
const REJECTION_CALL_NAME_MAX = 40;
const REJECTION_CALL_ARGS_MAX = 160;

function boundedText(raw, max) {
  const s = String(raw ?? "").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

export function recordRejection({ state, action, detail, sessionRetries, tool }) {
  if (action.mode !== "ticket") return;
  state.lastRejection = {
    ticket: action.pick.issue.number,
    attempt: state.retryAttempts + 1,
    attempts: sessionRetries + 1,
    at: new Date().toISOString(),
    message: boundedText(detail, REJECTION_MESSAGE_MAX),
    tool: tool?.name
      ? { name: boundedText(tool.name, REJECTION_CALL_NAME_MAX), args: boundedText(tool.args, REJECTION_CALL_ARGS_MAX) }
      : null,
  };
}
