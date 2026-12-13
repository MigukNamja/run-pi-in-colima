import assert from "node:assert/strict";
import { join } from "node:path";
import { bounded } from "./watchdogproc.mjs";
import { evidenceFor, isWatchdogKill, streamWatch, writeWatchdogArtifact } from "./watchdogevidence.mjs";
import { appendWatchdogNote } from "./watchdogreport.mjs";

export { evidenceFor, isWatchdogKill, streamWatch, writeWatchdogArtifact } from "./watchdogevidence.mjs";
export { watchdogArtifactPath } from "./watchdogevidence.mjs";
export { appendWatchdogNote, watchdogBlockedLine, watchdogNote, watchdogReportLines, watchdogReportSection } from "./watchdogreport.mjs";

const DEFAULT_SAMPLE_TIMEOUT_MS = 6000;

function shellQuote(value) {
  assert(typeof value === "string" || typeof value === "number", `shellQuote quotes ${JSON.stringify(value)} for the sampler's command line, and sampleFromHandle interpolates it into a node invocation, so anything else would land in that command as its own string form and run as words`);
  assert(value === null || !/[;&|`$<>]/.test(String(value)), `shellQuote wraps ${JSON.stringify(value)} in single quotes so the shell reads it as one word, and a quote metacharacter inside it is only safe to quote precisely because the quoting holds`);
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function withTimeout(promise, ms) {
  assert(Number.isSafeInteger(ms) && ms > 0, `withTimeout gives the sample ${ms}ms before the capture records it as failed, and a timer that is not a positive whole number of milliseconds either never fires or fires at once`);
  assert(ms <= 2_147_483_647, `withTimeout arms a timer for ${ms}ms, and a timeout past the range a timer holds fires immediately, which would fail the capture on a sample that is merely slow`);
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`sample exceeded ${ms}ms`)), ms);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function samplerFailure(result) {
  assert(result === null || result === undefined || typeof result === "object", `samplerFailure reads ${JSON.stringify(result)} as what the handle's exec returned for the sampler, and a result that is not an object carries no exit code at all, so a sampler that died would be read as a clean run`);
  if ((result?.exitCode ?? 0) === 0) return null;
  assert(result.exitCode === undefined || Number.isSafeInteger(result.exitCode), `samplerFailure compares the exit code ${JSON.stringify(result.exitCode)} against zero, and a code the provider reported as text would read as the failure of a run that exited cleanly`);
  return new Error(`watchdog sampler exited ${result?.exitCode}: ${bounded(result?.stderr ?? "", 200)}`);
}

function parsedSamplerLine(stdout) {
  assert(stdout === null || stdout === undefined || typeof stdout === "string", `parsedSamplerLine reads ${JSON.stringify(stdout)} as the output of the sampler the handle just ran, and a result with no text in it reports a sample that was taken as one that never came back`);
  const line = String(stdout ?? "").trim().split("\n").pop();
  let parsed;
  try {
    parsed = JSON.parse(line);
  } catch {
    throw new Error(`watchdog sampler returned no JSON: ${bounded(line, 200)}`);
  }
  assert(parsed === null || parsed === undefined || parsed.ok === undefined || typeof parsed.ok === "boolean", `parsedSamplerLine took ${JSON.stringify(parsed?.ok)} out of the sampler's record as its ok field, and the capture reads that one field to decide whether a sample arrived at all`);
  if (!parsed?.ok) throw new Error(parsed?.error ?? "watchdog sampler returned no ok record");
  return parsed;
}

export async function sampleFromHandle({ handle, sampleMs = 1200 } = {}) {
  assert(Number.isSafeInteger(Number(sampleMs)) && Number(sampleMs) > 0, `sampleFromHandle asks the sampler for ${JSON.stringify(sampleMs)}ms of watching, and that number is interpolated straight into the command line, so a value that is not a positive whole number would ask the sampler for a window it cannot read`);
  if (!handle || typeof handle.exec !== "function") throw new Error(`the sandbox handle the runner's provider.create() returned exposes no exec (got ${typeof handle?.exec}) — the capture records no process tree; give watchdogSandbox a sample of your own, or a handle whose exec runs the sampler`);
  const root = handle.worktreePath ?? handle.sandboxRepoPath ?? "/home/agent/workspace";
  assert(typeof root === "string" && root.length > 0, `sampleFromHandle runs the sampler from ${JSON.stringify(root)}, the worktree the handle reports, and an empty one is not nullish, so the fallback would not fire and the script would run against the sandbox's own directory`);
  const script = join(root, ".sandcastle", "watchdog-sample.mjs");
  const command = `node ${shellQuote(script)} --worktree ${shellQuote(root)} --sample-ms ${Number(sampleMs)}`;
  const result = await handle.exec(command, { cwd: root });
  const failure = samplerFailure(result);
  if (failure) throw failure;
  return parsedSamplerLine(result?.stdout);
}

function optionsWithLine(watch, execOptions) {
  assert(execOptions === null || execOptions === undefined || execOptions.onLine === undefined || typeof execOptions.onLine === "function", `optionsWithLine wraps the runner's own onLine, which is ${typeof execOptions?.onLine}, and the wrapper calls it once per stream line`);
  assert(watch === null || watch === undefined || typeof watch.line === "function", `optionsWithLine stamps the watch for every line it passes on, and the watch it was handed is a ${typeof watch}`);
  if (!execOptions.onLine) return execOptions;
  return {
    ...execOptions,
    onLine: (line) => {
      watch.line();
      try {
        execOptions.onLine(line);
      } catch (e) {
        watch.lineError = bounded(e?.message ?? e, 300);
      }
    },
  };
}

function execWatched(rawExec, watch, command, execOptions) {
  assert(typeof rawExec === "function", `execWatched hands the runner ${typeof rawExec} to run, and it calls that inside a promise the runner's own exec awaits, so a provider that does not hand back a function would fail the command with a TypeError`);
  assert(typeof command === "string", `execWatched runs ${JSON.stringify(command)} through the handle it wrapped, and a command that is not text would reach the sandbox as its own string form`);
  watch.execStarted();
  const options = optionsWithLine(watch, execOptions);
  return Promise.resolve()
    .then(() => rawExec(command, options))
    .finally(() => watch.execSettled());
}

async function sampleIntoWatch(handle, watch, sample, sampleTimeoutMs) {
  assert(typeof sample === "function", `sampleIntoWatch was handed ${typeof sample} to take the sample with, and it calls that with the handle and the watch to get the process tree`);
  assert(watch === null || watch === undefined || typeof watch === "object", `sampleIntoWatch hands ${JSON.stringify(watch)} to the sample so it can read the stream's own stamps, and a capture with no watch would sample a run it cannot attribute`);
  try {
    watch.snapshot = await withTimeout(Promise.resolve().then(() => sample({ handle, watch })), sampleTimeoutMs);
  } catch (e) {
    watch.sampleError = bounded(e?.message ?? e, 300);
  }
}

async function closeWatched(rawClose, handle, watch, sample, sampleTimeoutMs) {
  assert(typeof rawClose === "function", `closeWatched was handed ${typeof rawClose} to shut the handle with, and the capture calls it after the last sample so the sandbox is torn down exactly once`);
  assert(watch === null || watch === undefined || typeof watch === "object", `closeWatched stamps the watch closed at ${JSON.stringify(watch?.closedAt)}, and a watch that is not an object would take the stamp nowhere the evidence is read from`);
  watch.closedAt = watch.closedAt ?? Date.now();
  if (watch.activeExec() > 0) await sampleIntoWatch(handle, watch, sample, sampleTimeoutMs);
  return rawClose();
}

function createWatched(provider, watch, sample, sampleTimeoutMs, options) {
  assert(typeof provider?.create === "function", `createWatched builds its handle from ${typeof provider?.create}, and the runner calls create through the sandbox it wrapped`);
  assert(options === null || options === undefined || typeof options === "object", `createWatched passes ${JSON.stringify(options)} to the provider it wrapped, and a sandbox created from anything else would come up without the runner's worktree`);
  watch.iterationStartedAt = Date.now();
  watch.closedAt = null;
  watch.snapshot = null;
  watch.sampleError = null;
  const handle = provider.create(options);
  if (!handle || typeof handle.exec !== "function" || typeof handle.close !== "function") return handle;
  const rawExec = handle.exec.bind(handle);
  const rawClose = handle.close.bind(handle);
  const wrapped = { ...handle };
  wrapped.exec = (command, execOptions = {}) => execWatched(rawExec, watch, command, execOptions);
  wrapped.close = () => closeWatched(rawClose, handle, watch, sample, sampleTimeoutMs);
  return wrapped;
}

export function watchdogSandbox({ provider, watch, sample = sampleFromHandle, sampleTimeoutMs = DEFAULT_SAMPLE_TIMEOUT_MS } = {}) {
  assert(Number.isSafeInteger(sampleTimeoutMs) && sampleTimeoutMs > 0, `watchdogSandbox gives every sample ${sampleTimeoutMs}ms before the capture records it as failed, and that number reaches a timer that fires at once when it is not a positive whole number`);
  assert(sample === null || sample === undefined || typeof sample === "function", `watchdogSandbox was handed ${typeof sample} to take samples with, and the runner's session passes no sample of its own so the default is the one that runs`);
  if (!provider || typeof provider.create !== "function" || !watch) return provider;
  return { ...provider, create: (options) => createWatched(provider, watch, sample, sampleTimeoutMs, options) };
}

export function readingOf(snapshot) {
  assert(snapshot === null || snapshot === undefined || snapshot.agentFound === undefined || typeof snapshot.agentFound === "boolean", `readingOf reads agentFound ${JSON.stringify(snapshot?.agentFound)} out of the sample, and a truthy value that is not a boolean would report the agent as observed when the tree walk never saw it`);
  assert(snapshot === null || snapshot === undefined || snapshot.active === undefined || typeof snapshot.active === "boolean", `readingOf reads active ${JSON.stringify(snapshot?.active)} out of the sample, and a truthy value that is not a boolean would report descendants as still working on a tree that is idle`);
  if (!snapshot) return "unobserved";
  if (!snapshot.agentFound) return "agent-not-observed";
  if (snapshot.active) return "descendant-active";
  return "no-activity-observed";
}

export async function postWatchdogNote(postNote, errOut) {
  if (!postNote) return;
  assert(typeof postNote === "function", `postWatchdogNote was handed ${typeof postNote} to post with, and it awaits that call, so anything else would fail as a rejection the catch below would read as a failed post`);
  assert(errOut === null || errOut === undefined || typeof errOut.write === "function", `postWatchdogNote reports a failed post through ${JSON.stringify(errOut)}, and a writer that cannot take the line would lose the very failure it was asked to report`);
  try {
    await postNote();
  } catch (e) {
    errOut.write(`AFK queue: posting the watchdog capture failed — ${e?.message ?? e}; the artifact and the outbox note remain.\n`);
  }
}

export function captureWatchdog({ watch, rejected, now, floor, ticket, mode, root, outboxDir, state, night, errOut }) {
  assert(Array.isArray(night?.watchdogs), `captureWatchdog files the capture in ${JSON.stringify(night?.watchdogs)}, the night's list of watchdog records, and a push onto anything that is not an array would lose the capture after the artifact is already on disk`);
  assert(typeof errOut.write === "function", `captureWatchdog tells the operator which run went silent through ${JSON.stringify(errOut)}, and a writer that cannot take the line would leave the kill with no report but the artifact`);
  const evidence = evidenceFor({ watch, rejected, now, floor, ticket, mode });
  if (!evidence) return null;
  try {
    evidence.artifact = writeWatchdogArtifact({ root, evidence, now });
  } catch (e) {
    errOut.write(`AFK watchdog: writing the capture artifact failed — ${e?.message ?? e}; the note carries the observation.\n`);
  }
  state.lastWatchdog = evidence;
  night.watchdogs.push(evidence);
  try {
    appendWatchdogNote({ outboxDir, evidence, artifactRel: evidence.artifact });
  } catch (e) {
    errOut.write(`AFK watchdog: appending the capture to the outbox note failed — ${e?.message ?? e}; the artifact remains.\n`);
  }
  errOut.write(`AFK watchdog: ${ticket === null ? mode : `#${ticket}`} went silent — ${evidence.idleSecs ?? "no"}s after its last stream line, ${evidence.reading}; capture ${evidence.artifact ?? "artifact unwritten"}.\n`);
  return evidence;
}
