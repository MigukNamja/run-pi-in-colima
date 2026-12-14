import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { STAGING_BRANCH } from "./afksync.mjs";

function gitOut(args, root) {
  assert(Array.isArray(args) && args.every((a) => typeof a === "string"), `gitOut runs git with ${JSON.stringify(args)}, and an argv holding a non-string answers git's usage instead of the tree's state, which the blame reads back as a diff or a merge-base`);
  assert(typeof root === "string" && root.length > 0, `gitOut runs git in ${JSON.stringify(root)}, and an empty root runs it in the process cwd — a repository other than the one the refusal is attributed in`);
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
  assert(detail === null || detail === undefined || typeof detail === "string", `refusalNamedPaths reads ${typeof detail} as the captured refusal text, and a record that is not text yields no paths, so a refusal that named a path reads unattributed`);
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
  assert(paths.size <= text.length, `refusalNamedPaths collected ${paths.size} paths from ${text.length} characters of refusal text, and more paths than characters means a pattern matched text the boundary never printed`);
  return [...paths];
}

function changedNames(root, base, head) {
  assert(base === null || base === undefined || typeof base === "string", `changedNames diffs from ${JSON.stringify(base)}, and a range whose base is not a sha or an absent tip answers a diff git cannot read, which reads as no files changed in the session`);
  assert(head === null || head === undefined || typeof head === "string", `changedNames diffs to ${JSON.stringify(head)}, and a non-sha head makes the diff fail and the session's own commits invisible to the blame`);
  if (!base || !head) return null;
  const out = gitOut(["diff", "--name-only", `${base}..${head}`], root);
  if (out === null) return null;
  return out.split("\n").map((line) => line.trim()).filter(Boolean);
}

function nameSet(root, base, head) {
  assert(base === null || base === undefined || typeof base === "string", `nameSet builds the set the refusal's named paths are matched against over a range from ${JSON.stringify(base)}, which is a sha or an absent tip, and a base of another shape answers a diff git cannot read — an empty set reads this session's refusal as inherited`);
  assert(head === null || head === undefined || typeof head === "string", `nameSet builds the set the refusal's named paths are matched against over a range to ${JSON.stringify(head)}, which is a sha or an absent tip, and a head of another shape leaves the session's own commits out of the set`);
  const files = changedNames(root, base, head);
  return files === null ? null : new Set(files);
}

function sessionNameSet(root, startTip, tip) {
  assert(startTip === null || startTip === undefined || typeof startTip === "string", `sessionNameSet takes the session's recorded base as ${JSON.stringify(startTip)}, and the session diff is the whole of what separates this session's refusal from an inherited one`);
  assert(tip === null || tip === undefined || typeof tip === "string", `sessionNameSet diffs the session up to ${JSON.stringify(tip)}, and a head that is not the staging tip leaves the newest commits out of the session's file list`);
  const base = startTip ?? (tip ? gitOut(["merge-base", "HEAD", tip], root) : null);
  return nameSet(root, base, tip);
}

function inheritNameSet(root, startTip) {
  assert(startTip === null || startTip === undefined || typeof startTip === "string", `inheritNameSet diffs the inherited strand from ${JSON.stringify(startTip)}, and a base that is not a sha makes the inherited set empty, so an inherited refusal reads as this session's own`);
  assert(typeof root === "string", `inheritNameSet asks git in ${JSON.stringify(root)}, and a cwd that is not the repository answers no merge-base, emptying the inherited set`);
  const base = gitOut(["merge-base", "HEAD", startTip], root);
  return nameSet(root, base, startTip);
}

function blameVerdict(named, own, ambiguous) {
  assert(Array.isArray(named), `blameVerdict counts ${typeof named} refusal-named paths, and a named list that is not an array reads every refusal as unattributed`);
  assert(Array.isArray(own) && Array.isArray(ambiguous), `blameVerdict weighs ${typeof own} session-owned paths against ${typeof ambiguous} inherited ones, and a non-array there decides the verdict from an undefined length`);
  if (named.length === 0 || ambiguous.length > 0) return "unattributed";
  return own.length > 0 ? "own" : "inherited";
}

export function refusalBlame({ root, startTip, refusal }) {
  assert(typeof root === "string", `refusalBlame asks git which files the refused sync touched in ${JSON.stringify(root)}, and a cwd that is not the repository empties both the session and the inherited file list`);
  assert(refusal === null || refusal === undefined || typeof refusal === "object", `refusalBlame reads the named paths out of the refusal record ${JSON.stringify(refusal?.kind)}, and a record it cannot read names no path, so the night stops unattributed`);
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
  assert(typeof kind === "string" && kind.length > 0, `refusalAttributionText tells the operator the sync was refused by ${JSON.stringify(kind)}, and a blank kind stops the night without naming the refusal`);
  assert(typeof blame?.verdict === "string", `refusalAttributionText picks its line on the blame verdict ${JSON.stringify(blame?.verdict)}, and an absent verdict prints the unattributed line for a refusal this session caused`);
  if (blame.verdict === "own") return `sync refused (${kind}) — this session's commits cannot land`;
  if (blame.verdict === "inherited") return `sync refused (${kind}) — the branch could not land before this session; it is not this session's refusal`;
  return `sync refused (${kind}) — the refusal cannot be attributed to this session; the strand is kept and the repair guide is above`;
}

export function forbiddenWorkWarning(ownPaths) {
  assert(Array.isArray(ownPaths), `forbiddenWorkWarning names ${typeof ownPaths} refused paths, and it joins them into the one line that tells the operator their own commits caused the refusal`);
  assert(ownPaths.length > 0, `forbiddenWorkWarning warns about ${ownPaths.length} refused paths, and an empty list says this session's commits touched nothing`);
  return `AFK queue: this session's own commits touch the refused path(s): ${ownPaths.join(", ")} — evidence, not blame.\n`;
}

export const ENV_BREAKER_STREAK = 3;
export const ENV_BREAKER_MIN_TICKETS = 2;

export function rejectionSignature(detail) {
  assert(detail === null || detail === undefined || typeof detail === "string", `rejectionSignature signs the rejection from ${JSON.stringify(String(detail))}, and a detail that is not text signs every unrelated failure alike, so one ticket's refusals break the streak on another's`);
  const signature = String(detail ?? "")
    .split("\n")[0]
    .replace(/#?\d+/g, "N")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
  assert(signature.length <= 200, `rejectionSignature answers ${signature.length} characters as the signature the environment streak matches on, and the fold slices at 200 because the record stores it whole — a fold that stops slicing puts the whole refusal into the signature the next session's streak is compared against`);
  return signature;
}

export function noteRejectionSignature(state, action, detail) {
  assert(detail === null || detail === undefined || typeof detail === "string", `noteRejectionSignature signs the rejection as ${JSON.stringify(String(detail).slice(0, 40))}, and a detail that is not text gives every unrelated failure the same signature`);
  if (action.mode !== "ticket") return null;
  const { issue } = action.pick;
  const ticket = issue.number;
  assert(Number.isInteger(ticket), `noteRejectionSignature keys the environment streak on ticket ${JSON.stringify(ticket)}, and a ticket that is not a number lets one ticket's rejections break another ticket's streak`);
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
  assert(raw === null || raw === undefined || typeof raw === "string", `boundedText folds the rejection into the one line the next session's prompt is built from, handed ${typeof raw}, and a value that is neither text nor absent folds to "null" and hides the rejection it stands for`);
  const s = String(raw ?? "").replace(/\s+/g, " ").trim();
  const bounded = s.length > max ? `${s.slice(0, max - 1)}…` : s;
  assert(Number.isInteger(max) && max > 1 && bounded.length <= max, `boundedText answers ${bounded.length} characters against the ${max} the record allows, and a bound that is not a whole number above one makes the fold's own slice-and-ellipsis step answer more than the record holds`);
  return bounded;
}

export function recordRejection({ state, action, detail, sessionRetries, tool }) {
  assert(Number.isInteger(sessionRetries), `recordRejection records this rejection as attempt ${sessionRetries + 1} of the session, and a retry count that is not a number writes NaN into the record the next session's prompt is built from`);
  if (action.mode !== "ticket") return;
  const { issue } = action.pick;
  state.lastRejection = {
    ticket: issue.number,
    detail,
    tool: tool?.name ?? null,
    attempt: state.retryAttempts + 1,
    attempts: sessionRetries + 1,
    at: new Date().toISOString(),
    message: boundedText(detail, REJECTION_MESSAGE_MAX),
    tool: tool?.name
      ? { name: boundedText(tool.name, REJECTION_CALL_NAME_MAX), args: boundedText(tool.args, REJECTION_CALL_ARGS_MAX) }
      : null,
  };
  assert(Number.isInteger(state.lastRejection.ticket), `recordRejection files the rejection under ticket ${JSON.stringify(state.lastRejection.ticket)}, and a ticket that is not a number leaves the next session's prompt blaming a rejection no ticket had`);
}
