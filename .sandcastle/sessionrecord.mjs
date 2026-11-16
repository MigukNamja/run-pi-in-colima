#!/usr/bin/env node
/**
 * Seam: a queue run -> what the session's own record says about it (#698).
 *
 * Three readings of the same artifact, the host session pi writes per run: the
 * transcripts the human-only classification is derived from
 * (humanonlydenial.mjs), the final turn's error, and — only when the run
 * rejected as a silent session, never on an infrastructure failure — the tool
 * calls the runner itself observed (an attempt is not proof the wall fired).
 *
 * The blocked wording lives here too, beside the evidence that triggers it, so
 * the queue's guard only decides WHEN a run is blocked, never what it says.
 */
import { humanOnlyDenial } from "./humanonlydenial.mjs";
import { humanOnlySurface, SET_REL } from "./humanonlymounts.mjs";

const ATTEMPT_CAP = 200;

const WATCHDOG_KILL = /idle for \d+ seconds|no output received/i;

export function rememberedCall({ lastCall, attempts, event }) {
  lastCall.name = event.name;
  lastCall.args = event.formattedArgs;
  if (attempts.length < ATTEMPT_CAP) attempts.push({ name: event.name, args: event.formattedArgs });
}

export function attemptedCalls({ rejected, attempts }) {
  if (!WATCHDOG_KILL.test(String(rejected?.message ?? ""))) return [];
  return attempts;
}

async function sessionTranscripts(agent, repoRoot, runResult) {
  const out = [];
  for (const iteration of runResult?.iterations ?? []) {
    const sessionId = iteration?.sessionId;
    if (!sessionId) continue;
    try {
      const raw = await agent?.sessionStorage?.readHostSession?.(repoRoot, sessionId);
      if (raw) out.push(String(raw));
    } catch {
      continue;
    }
  }
  return out;
}

export async function humanOnlyDenialFor({ agent, root, runResult, rejected, attempts = [] }) {
  let surface;
  try {
    surface = humanOnlySurface(root);
  } catch {
    return null;
  }
  return humanOnlyDenial({
    surface,
    transcripts: await sessionTranscripts(agent, root, runResult),
    attempts: attemptedCalls({ rejected, attempts }),
  });
}

export function blockedLine({ ticket, denial }) {
  return `AFK queue: #${ticket} blocked — a write to the human-only path \`${denial}\` was refused: the human-only image path set (${SET_REL}) is mounted read-only in the sandbox, so the edit cannot happen and there is nothing to commit. The ticket stays open and the queue moves on.\n`;
}
