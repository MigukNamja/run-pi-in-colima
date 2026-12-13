import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { networkSignatureOf, deepGateMisconfigRefusal, deepProgressLine, deepMarkerLine, staleMarkerLines, deepReuseLine, deepSkipRefusal, deepFailRefusal, deepNetworkRefusal } from "../afkdeepgate.mjs";
import { git } from "./afksync-base.mjs";
import { runGateCommand, skipLineOf } from "./afksync-bounded.mjs";
import { readDeepRequired, readStaleDeepRequired, writeDeepRequired, clearDeepRequired, readDeepPass, writeDeepPass, landedTicketNumbers, pendingTicketNumbers } from "./afksync-deeprecord.mjs";
import { passStillFresh, treePassStillFresh } from "./afksync-freshness.mjs";
import { addGateWorktree, gateKeysFor, gateTempPaths, removeGateWorktree } from "./afksync-gatetree.mjs";

export function ensureDeepRequiredBestEffort({ root, gate, tickets, pending, branch, out }) {
  assert(typeof root === "string" && root.length > 0, `ensureDeepRequiredBestEffort resolves ${branch} with git at root and persists the marker under it, and a root of ${JSON.stringify(root)} would set a marker no boundary ever reads back`);
  assert(typeof out?.write === "function", `ensureDeepRequiredBestEffort reports a marker it could not persist by writing to out, and out arrived as ${typeof out}, so the warning would be lost and the crossing would publish untested`);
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
  assert(typeof full === "string", `deepSkipReasonOf splits the gate's whole captured log into lines to find the one the smoke prints when it declines to run, and ${typeof full} cannot be split, so a gate that exited 0 would take the refusal path inside a passing boundary`);
  const line = skipLineOf(full, (l) => l.startsWith("skip:"));
  const reason = line ? line.trim() : null;
  assert(reason === null || reason.length > 0, `deepSkipReasonOf hands runDeepSmoke ${JSON.stringify(reason)} back, and deepSkipRefusal prints it inside the refusal's own wording — a blank reason would refuse the crossing as "the gate skipped" without naming why`);
  return reason;
}

export async function runDeepSmoke({ wt, gate, logPath }) {
  assert(typeof wt === "string" && wt.length > 0, `runDeepSmoke spawns the gate's command with cwd ${JSON.stringify(wt)}, the throwaway worktree at the publishable tree, and an empty or missing cwd would run the host system test against the launcher's own directory`);
  assert(Number.isFinite(gate.timeoutSecs) && gate.timeoutSecs > 0, `runDeepSmoke bounds the host system test with ${JSON.stringify(gate.timeoutSecs)} seconds, and a bound that is not a positive number leaves the smoke running with no backstop behind it`);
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
  assert(typeof root === "string" && root.length > 0, `deepAttemptInWorktree builds its throwaway worktree and its log under root, checks the tree out there and removes it again in the finally, and a root of ${JSON.stringify(root)} would leave a worktree registered against a repository that is not this run's`);
  assert(typeof out?.write === "function", `deepAttemptInWorktree announces the attempt through out before the smoke starts, and out arrived as ${typeof out}, so a crossing would run the host system test with nothing in the log saying it did`);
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
  assert(typeof sig === "string", `networkRetryLines prints ${JSON.stringify(sig)} as the network failure the retry is answering, and a signature that is not text would put its stringified form into the operator's log where a signature is meant to be read`);
  assert(sig.length > 0, `networkRetryLines names the signature the retry counted apart from the repair budget, and an empty signature would tell the operator the deep gate hit a network failure and not say which one`);
  return `==> The AFK run's deep gate hit a network failure; retrying once.\n    ${sig} — same gate, fresh throwaway worktree; counted apart from the repair budget (deep-gate network retry 1 of 1).\n`;
}

export async function deepRetryOnNetwork({ first, attempt }) {
  assert(first !== null && typeof first === "object", `deepRetryOnNetwork reads ${JSON.stringify(first)}'s network signature to decide whether a second attempt is owed, and a first attempt that is not a record would be returned as the boundary's result`);
  assert(typeof attempt.out?.write === "function", `deepRetryOnNetwork prints the retry line to attempt.out and hands the same attempt to the second run, and out arrived as ${typeof attempt?.out}, so the retry would happen with nothing recorded that it did`);
  const sig = first.network;
  if (!sig) return first;
  attempt.out.write(networkRetryLines(sig));
  const second = await deepAttemptInWorktree({ ...attempt, announce: false });
  if (!second.refusal || !second.network) return second;
  return { refusal: deepNetworkRefusal({ first: sig, second: second.network, refusal: second.refusal }) };
}

export function deepTrigger({ root, branch, gate, landedTickets, out }) {
  assert(typeof root === "string" && root.length > 0, `deepTrigger re-derives the landed and pending ticket sets with git at root and reads the marker under it, and a root of ${JSON.stringify(root)} would decide the crossing on a tree that is not this run's`);
  assert(typeof out?.write === "function", `deepTrigger prints the stale-marker notice to out when the standing marker is from an older schema, and out arrived as ${typeof out}, so the human would be told nothing about a marker the run is ignoring`);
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
  assert(keys !== null && typeof keys === "object", `deepFreshPass compares the recorded pass against ${JSON.stringify(keys)} to decide whether a whole-tree result still applies, and passStillFresh reads .tip, .head and .tree off those keys, so a non-record would decide that by reading undefined`);
  assert(typeof out?.write === "function", `deepFreshPass prints the reuse line to out before it clears the marker, and out arrived as ${typeof out}, so the log would show a re-run with no record of the pass being reused`);
  const pass = readDeepPass(root);
  if (!(treeKeyed ? treePassStillFresh(pass, keys) : passStillFresh(pass, keys))) return false;
  out.write(deepReuseLine({ branch, pass, treeKeyed }));
  clearDeepRequired(root);
  return true;
}

export function recordDeepPass({ root, keys, out }) {
  assert(typeof out?.write === "function", `recordDeepPass reports a pass it could not record by writing to out, and out arrived as ${typeof out}, so the failure to persist would be silent and the next boundary would trust a pass that was never written`);
  assert(keys !== null && typeof keys === "object", `recordDeepPass stores ${JSON.stringify(keys)} as the pass's keys, and deepFreshPass later compares a recorded pass against them, so a record that is not one can never be recognised as fresh`);
  try {
    writeDeepPass(root, { ...keys, testedAt: new Date().toISOString() });
  } catch (e) {
    out.write(`WARNING: the deep gate passed but recording the pass failed (${e?.message ?? e}) — the next boundary re-runs it.\n`);
  }
}

export function deepAnnounce({ gate, out, trigger }) {
  assert(trigger !== null && typeof trigger === "object", `deepAnnounce reads ${JSON.stringify(trigger)} to tell whether the marker stands and how many tickets carried the crossing, and a trigger that is not a record would announce a threshold crossing the run never reached`);
  assert(Number.isFinite(gate.minTickets) && gate.minTickets >= 0, `deepAnnounce prints the threshold ${JSON.stringify(gate.minTickets)} beside the ticket count, and deepProgressLine interpolates it into the operator's log, where a threshold that is not a finite number would print a comparison the operator cannot act on`);
  const markerTickets = Number.isFinite(Number(trigger.marker?.landed)) ? Number(trigger.marker.landed) : trigger.tickets;
  out.write(trigger.marker ? deepMarkerLine({ gate, tickets: markerTickets }) : deepProgressLine({ gate, tickets: trigger.tickets }));
}

export async function gateDeepTest({ root, tree, branch, gate, out, commit = null, landedTickets = null, gateKeys = null, treeKeyed = false }) {
  assert(typeof root === "string" && root.length > 0, `gateDeepTest makes tmp/ under root, keys the pass on the tree at root and hands root to every git call the crossing makes, and a root of ${JSON.stringify(root)} would test a tree that is not the publishable one`);
  assert(gate !== null && typeof gate === "object", `gateDeepTest asks deepGateMisconfigRefusal about ${JSON.stringify(gate)} before anything runs and later bounds the smoke with its timeoutSecs, and a gate that is not a record would be judged misconfigured by reading a field off nothing`);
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
