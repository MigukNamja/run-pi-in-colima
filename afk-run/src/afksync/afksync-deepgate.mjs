import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { networkSignatureOf, deepGateMisconfigRefusal, deepProgressLine, deepMarkerLine, staleMarkerLines, deepReuseLine, deepSkipRefusal, deepFailRefusal, deepNetworkRefusal } from "../afkdeepgate.mjs";
import { git } from "./afksync-base.mjs";
import { runGateCommand, skipLineOf } from "./afksync-bounded.mjs";
import { readDeepRequired, readStaleDeepRequired, writeDeepRequired, clearDeepRequired, readDeepPass, writeDeepPass, landedTicketNumbers, pendingTicketNumbers } from "./afksync-deeprecord.mjs";
import { passStillFresh, treePassStillFresh } from "./afksync-freshness.mjs";
import { addGateWorktree, gateKeysFor, gateTempPaths, removeGateWorktree } from "./afksync-gatetree.mjs";

export function ensureDeepRequiredBestEffort({ root, gate, tickets, pending, branch, out }) {
  try {
    writeDeepRequired(root, {
      requiredAt: new Date().toISOString(),
      landed: tickets,
      minTickets: gate.minTickets,
      pending: [...pending].sort((a, b) => a - b),
      tip: (git(["rev-parse", branch], root).stdout || "").trim() || null,
    });
  } catch (e) {
    out.write(`WARNING: the deep gate could not persist the deepRequired marker (${e?.message ?? e}) — the threshold check re-derives the requirement at the next boundary, but a crash mid-test would not re-run the deep test.\n`);
  }
}

export function deepSkipReasonOf(full) {
  const line = skipLineOf(full, (l) => l.startsWith("skip:"));
  return line ? line.trim() : null;
}

export async function runDeepSmoke({ wt, gate, logPath }) {
  const step = await runGateCommand({ cwd: wt, argv: gate.argv, timeoutSecs: gate.timeoutSecs, logPath, env: { ...process.env, CI: "true", RPI_E2E: "1" } });
  if (step.r.status === 0) {
    const skipReason = deepSkipReasonOf(step.full);
    if (!skipReason) return { refusal: null };
    return deepSkipRefusal({ skipReason, tail: step.tail });
  }
  const network = step.r.timedOut ? null : networkSignatureOf(step.full);
  return { ...deepFailRefusal({ r: step.r, gate, tail: step.tail }), network };
}

export async function deepAttemptInWorktree({ root, tree, branch, commit, gate, out, trigger, announce }) {
  const { wt, logPath } = gateTempPaths(root, "afk-deep");
  try {
    const added = addGateWorktree({ root, tree, branch, commit, wt, what: " for the deep gate" });
    if (added.refusal) return { refusal: added.refusal };
    if (announce) deepAnnounce({ gate, out, trigger });
    return await runDeepSmoke({ wt, gate, logPath });
  } finally {
    removeGateWorktree({ root, wt, logPath });
  }
}

export function networkRetryLines(sig) {
  return `==> The AFK run's deep gate hit a network failure; retrying once.\n    ${sig} — same gate, fresh throwaway worktree; counted apart from the repair budget (deep-gate network retry 1 of 1).\n`;
}

export async function deepRetryOnNetwork({ first, attempt }) {
  const sig = first.network;
  if (!sig) return first;
  attempt.out.write(networkRetryLines(sig));
  const second = await deepAttemptInWorktree({ ...attempt, announce: false });
  if (!second.refusal || !second.network) return second;
  return { refusal: deepNetworkRefusal({ first: sig, second: second.network, refusal: second.refusal }) };
}

export function deepTrigger({ root, branch, gate, landedTickets, out }) {
  const landed = landedTickets instanceof Set ? new Set(landedTickets) : landedTicketNumbers(root);
  const pending = pendingTicketNumbers(root, branch);
  for (const n of pending) landed.add(n);
  const marker = readDeepRequired(root);
  const stale = marker ? null : readStaleDeepRequired(root);
  if (stale) out.write(staleMarkerLines(stale));
  if (landed.size < gate.minTickets && !marker) return null;
  if (landed.size >= gate.minTickets) ensureDeepRequiredBestEffort({ root, gate, tickets: landed.size, pending, branch, out });
  return { tickets: landed.size, marker };
}

export function deepFreshPass({ root, keys, branch, out, treeKeyed = false }) {
  const pass = readDeepPass(root);
  if (!(treeKeyed ? treePassStillFresh(pass, keys) : passStillFresh(pass, keys))) return false;
  out.write(deepReuseLine({ branch, pass, treeKeyed }));
  clearDeepRequired(root);
  return true;
}

export function recordDeepPass({ root, keys, out }) {
  try {
    writeDeepPass(root, { ...keys, testedAt: new Date().toISOString() });
  } catch (e) {
    out.write(`WARNING: the deep gate passed but recording the pass failed (${e?.message ?? e}) — the next boundary re-runs it.\n`);
  }
}

export function deepAnnounce({ gate, out, trigger }) {
  const markerTickets = Number.isFinite(Number(trigger.marker?.landed)) ? Number(trigger.marker.landed) : trigger.tickets;
  out.write(trigger.marker ? deepMarkerLine({ gate, tickets: markerTickets }) : deepProgressLine({ gate, tickets: trigger.tickets }));
}

export async function gateDeepTest({ root, tree, branch, gate, out, commit = null, landedTickets = null, gateKeys = null, treeKeyed = false }) {
  const misconfig = deepGateMisconfigRefusal(gate);
  if (misconfig) return misconfig;
  const trigger = deepTrigger({ root, branch, gate, landedTickets, out });
  if (!trigger) return null;
  const keys = gateKeysFor({ root, tree, branch, gateKeys });
  if (deepFreshPass({ root, keys, branch, out, treeKeyed })) return null;
  mkdirSync(join(root, "tmp"), { recursive: true });
  const attempt = { root, tree, branch, commit, gate, out, trigger };
  const first = await deepAttemptInWorktree({ ...attempt, announce: true });
  const result = first.refusal ? await deepRetryOnNetwork({ first, attempt }) : first;
  if (result.refusal) return result.refusal;
  recordDeepPass({ root, keys, out });
  clearDeepRequired(root);
  return null;
}
