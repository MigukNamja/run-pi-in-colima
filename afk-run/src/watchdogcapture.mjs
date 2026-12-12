import { join } from "node:path";
import { bounded } from "./watchdogproc.mjs";
import { evidenceFor, isWatchdogKill, streamWatch, writeWatchdogArtifact } from "./watchdogevidence.mjs";
import { appendWatchdogNote } from "./watchdogreport.mjs";

export { evidenceFor, isWatchdogKill, streamWatch, writeWatchdogArtifact } from "./watchdogevidence.mjs";
export { watchdogArtifactPath } from "./watchdogevidence.mjs";
export { appendWatchdogNote, watchdogBlockedLine, watchdogNote, watchdogReportLines, watchdogReportSection } from "./watchdogreport.mjs";

const DEFAULT_SAMPLE_TIMEOUT_MS = 6000;

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`sample exceeded ${ms}ms`)), ms);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function samplerFailure(result) {
  if ((result?.exitCode ?? 0) === 0) return null;
  return new Error(`watchdog sampler exited ${result?.exitCode}: ${bounded(result?.stderr ?? "", 200)}`);
}

function parsedSamplerLine(stdout) {
  const line = String(stdout ?? "").trim().split("\n").pop();
  let parsed;
  try {
    parsed = JSON.parse(line);
  } catch {
    throw new Error(`watchdog sampler returned no JSON: ${bounded(line, 200)}`);
  }
  if (!parsed?.ok) throw new Error(parsed?.error ?? "watchdog sampler returned no ok record");
  return parsed;
}

export async function sampleFromHandle({ handle, sampleMs = 1200 } = {}) {
  if (!handle || typeof handle.exec !== "function") throw new Error(`the sandbox handle the runner's provider.create() returned exposes no exec (got ${typeof handle?.exec}) — the capture records no process tree; give watchdogSandbox a sample of your own, or a handle whose exec runs the sampler`);
  const root = handle.worktreePath ?? handle.sandboxRepoPath ?? "/home/agent/workspace";
  const script = join(root, ".sandcastle", "watchdog-sample.mjs");
  const command = `node ${shellQuote(script)} --worktree ${shellQuote(root)} --sample-ms ${Number(sampleMs)}`;
  const result = await handle.exec(command, { cwd: root });
  const failure = samplerFailure(result);
  if (failure) throw failure;
  return parsedSamplerLine(result?.stdout);
}

function optionsWithLine(watch, execOptions) {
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
  watch.execStarted();
  const options = optionsWithLine(watch, execOptions);
  return Promise.resolve()
    .then(() => rawExec(command, options))
    .finally(() => watch.execSettled());
}

async function sampleIntoWatch(handle, watch, sample, sampleTimeoutMs) {
  try {
    watch.snapshot = await withTimeout(Promise.resolve().then(() => sample({ handle, watch })), sampleTimeoutMs);
  } catch (e) {
    watch.sampleError = bounded(e?.message ?? e, 300);
  }
}

async function closeWatched(rawClose, handle, watch, sample, sampleTimeoutMs) {
  watch.closedAt = watch.closedAt ?? Date.now();
  if (watch.activeExec() > 0) await sampleIntoWatch(handle, watch, sample, sampleTimeoutMs);
  return rawClose();
}

function createWatched(provider, watch, sample, sampleTimeoutMs, options) {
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
  if (!provider || typeof provider.create !== "function" || !watch) return provider;
  return { ...provider, create: (options) => createWatched(provider, watch, sample, sampleTimeoutMs, options) };
}

export function readingOf(snapshot) {
  if (!snapshot) return "unobserved";
  if (!snapshot.agentFound) return "agent-not-observed";
  if (snapshot.active) return "descendant-active";
  return "no-activity-observed";
}

export async function postWatchdogNote(postNote, errOut) {
  if (!postNote) return;
  try {
    await postNote();
  } catch (e) {
    errOut.write(`AFK queue: posting the watchdog capture failed — ${e?.message ?? e}; the artifact and the outbox note remain.\n`);
  }
}

export function captureWatchdog({ watch, rejected, now, floor, ticket, mode, root, outboxDir, state, night, errOut }) {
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
