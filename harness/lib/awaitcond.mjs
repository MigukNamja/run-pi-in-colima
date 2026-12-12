import { appendFileSync, mkdirSync } from "node:fs";
import { loadavg } from "node:os";
import { join } from "node:path";
import { telemetryDir } from "../../.github/scripts/suite-telemetry.mjs";
import { suiteTestTimeoutMs } from "../../.github/scripts/suite-guard.mjs";

export const SAMPLE_EVERY = 10;
export const FAST_FRACTION = 0.1;
export const SUCCESS_CAP = 50;
export const RECORD_CAP = 500;
export const POLL_START_MS = 5;
export const POLL_MAX_MS = 200;

const state = { fast: 0, written: 0, kept: 0 };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function admitForRecording(outcome, waitedMs, budgetMs) {
  if (outcome !== "ok") return true;
  if (state.written >= RECORD_CAP) return false;
  if (outcome !== "ok" || waitedMs >= budgetMs * FAST_FRACTION) return true;
  state.fast += 1;
  if ((state.fast - 1) % SAMPLE_EVERY !== 0 || state.kept >= SUCCESS_CAP) return false;
  state.kept += 1;
  return true;
}

function record(entry) {
  const dir = telemetryDir();
  if (!dir || !admitForRecording(entry.outcome, entry.waitedMs, entry.budgetMs)) return;
  try {
    mkdirSync(dir, { recursive: true });
    const line = { t: new Date().toISOString(), ...entry, loadavg1: Number(loadavg()[0].toFixed(2)) };
    appendFileSync(join(dir, `waits.${process.pid}.ndjson`), `${JSON.stringify(line)}\n`);
    state.written += 1;
  } catch {
    return;
  }
}

export async function awaitCond(what, check, { budgetMs = suiteTestTimeoutMs(), intervalMs, observe }) {
  const start = Date.now();
  const deadline = start + budgetMs;
  let polls = 0;
  let delay = POLL_START_MS;
  let lastObserved;
  const poll = async () => {
    polls += 1;
    const got = await check();
    lastObserved = observe ? await observe() : got;
    return got;
  };
  while (Date.now() < deadline) {
    if (await poll()) return finish("ok");
    await sleep(intervalMs ?? delay);
    delay = Math.min(delay * 2, POLL_MAX_MS);
  }
  if (await poll()) return finish("ok");
  finish("timeout");
  throw new Error(`timed out after ${Date.now() - start}ms of ${budgetMs}ms waiting for ${what}; last observed: ${JSON.stringify(lastObserved)}`);

  function finish(outcome) {
    const shown = typeof lastObserved === "string" ? lastObserved.slice(-200) : lastObserved;
    record({ what, budgetMs, waitedMs: Date.now() - start, polls, outcome, lastObserved: shown ?? null });
    return true;
  }
}
