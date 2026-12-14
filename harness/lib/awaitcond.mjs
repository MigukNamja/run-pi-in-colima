import assert from "node:assert/strict";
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

const sleep = (ms) => {
  assert(Number.isFinite(ms), `sleep was asked to hold the poll for ${JSON.stringify(ms)}, and setTimeout coerces a non-number to 0 — the backoff loop would spin at full speed between polls and starve the condition it is waiting for`);
  assert(ms >= 0, `sleep was asked to hold the poll for ${JSON.stringify(ms)} milliseconds, and a negative delay is clamped to fire on the next tick — the caller's doubling of the interval would never take effect`);
  return new Promise((r) => setTimeout(r, ms));
};

function admitForRecording(outcome, waitedMs, budgetMs) {
  assert(Number.isFinite(waitedMs) && waitedMs >= 0, `admitForRecording was told the wait for the condition took ${JSON.stringify(waitedMs)}, and a negative or non-numeric duration compares below every threshold — every fast success would be admitted and the telemetry file would grow without bound`);
  assert(Number.isFinite(budgetMs) && budgetMs > 0, `admitForRecording was told the budget is ${JSON.stringify(budgetMs)} milliseconds, and a zero or negative budget makes the fast-fraction threshold zero too — every success is then recorded and the cap is what stops it`);
  if (outcome !== "ok") return true;
  if (state.written >= RECORD_CAP) return false;
  if (outcome !== "ok" || waitedMs >= budgetMs * FAST_FRACTION) return true;
  state.fast += 1;
  if ((state.fast - 1) % SAMPLE_EVERY !== 0 || state.kept >= SUCCESS_CAP) return false;
  state.kept += 1;
  return true;
}

function record(entry) {
  assert(typeof entry === "object" && entry !== null, `record was handed ${JSON.stringify(entry)} as the wait to append, and every field of the ndjson row is read off that value — a non-object row appends the string "undefined" and the file no longer parses`);
  assert(typeof entry.what === "string" && entry.what.length > 0, `record was handed a wait for ${JSON.stringify(entry.what)}, which is the key every row is read back by — an empty name makes a row that names no condition and cannot be found again`);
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
  const start = performance.now();
  const deadline = start + budgetMs;
  let polls = 0;
  let delay = POLL_START_MS;
  let lastObserved;
  assert(what?.length > 0, `awaitCond was asked to wait for ${JSON.stringify(what)}, which is what the timeout error names — an empty name prints "waiting for ; last observed" and sends the reader after the wrong condition`);
  assert(budgetMs > 0, `awaitCond was given a budget of ${JSON.stringify(budgetMs)} milliseconds, and a zero or negative budget makes the deadline already past — the condition would be polled once and declared timed out without a chance to turn true`);
  const poll = async () => {
    assert(observe === undefined || typeof observe === "function", `awaitCond was given ${JSON.stringify(observe)} to observe the condition for ${JSON.stringify(what)}, and it is awaited as a function — anything else throws inside the poll and the wait fails with the observer's error rather than the timeout`);
    polls += 1;
    assert(Number.isInteger(polls) && polls > 0, `poll counted pass ${JSON.stringify(polls)} of the wait for ${JSON.stringify(what)}, and that count is what the telemetry row reports as how long the condition took — a counter that is not a count makes every recorded wait unreadable`);
    const got = await check();
    lastObserved = observe ? await observe() : got;
    return got;
  };
  while (performance.now() < deadline) {
    if (await poll()) return finish("ok");
    await sleep(intervalMs ?? delay);
    delay = Math.min(delay * 2, POLL_MAX_MS);
  }
  if (await poll()) return finish("ok");
  finish("timeout");
  throw new Error(`timed out after ${Math.round(performance.now() - start)}ms of ${budgetMs}ms waiting for ${what}; last observed: ${JSON.stringify(lastObserved)}`);

  function finish(outcome) {
    assert(["ok", "timeout"].includes(outcome), `finish was told the wait for ${JSON.stringify(what)} ended as ${JSON.stringify(outcome)}, and those are the only two rows the telemetry reader knows — any other value writes a row nobody aggregates`);
    const shown = typeof lastObserved === "string" ? lastObserved.slice(-200) : lastObserved;
    assert(String(shown).length <= 200, `finish recorded ${JSON.stringify(shown)} as the last thing the wait for ${JSON.stringify(what)} saw, and the row is truncated to 200 characters — an observation that outgrew the cap would put a whole log line into a column the reader expects to be bounded`);
    record({ what, budgetMs, waitedMs: Math.round(performance.now() - start), polls, outcome, lastObserved: shown ?? null });
    return true;
  }
}
