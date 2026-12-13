import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const IDLE_TIMEOUT_SECS = 600;

export function isWatchdogKill(raw) {
  assert(
    raw === null || raw === undefined || typeof raw === "string" || typeof raw === "object",
    `isWatchdogKill is asked about ${JSON.stringify(raw)}, which arrives as the runner's rejection or as its message text; a number or a flag would be stringified into a line that names no idle timeout and the kill would be filed as an ordinary failure`,
  );
  assert(
    typeof raw !== "object" || raw === null || typeof raw.message === "string",
    `isWatchdogKill is asked about ${JSON.stringify(raw)}, an object with no message string in it, and the matcher falls through to String(raw), so the rejection would be read as "[object Object]" and the watchdog kill would go unrecognised`,
  );
  return /idle for \d+ seconds|no output received/i.test(String(raw?.message ?? raw ?? ""));
}

export function streamWatch({ now = () => Date.now() } = {}) {
  assert(typeof now === "function", `streamWatch takes the time from ${typeof now}, and every stamp below is a reading of the clock the runner injects`);
  const startedAt = now();
  assert(Number.isFinite(startedAt), `streamWatch stamped the watch at ${JSON.stringify(startedAt)}, and evidenceFor subtracts these stamps to report the idle seconds, so a clock that does not answer a number would file the kill with no idle time at all`);
  let firstExecPending = 0;
  return {
    startedAt,
    iterationStartedAt: startedAt,
    lastStreamAt: null,
    lastEventAt: null,
    lastToolCall: null,
    closedAt: null,
    snapshot: null,
    sampleError: null,
    events: 0,
    execStarted() {
      assert(Number.isSafeInteger(firstExecPending), `execStarted raises the pending count from ${firstExecPending}, and closeWatched reads activeExec() above zero to decide whether to sample before the sandbox is torn down, so a count that is not a whole number would never ask for a sample`);
      assert(Number.isSafeInteger(this.events), `execStarted takes the iteration's stamp against the ${this.events} events already counted on this watch, and evidenceFor writes that count out as the session's event total`);
      firstExecPending++;
      this.iterationStartedAt = this.iterationStartedAt ?? now();
    },
    execSettled() {
      assert(Number.isSafeInteger(firstExecPending), `execSettled lowers the pending count from ${firstExecPending}, and the floor of zero below keeps a close that arrives before any exec from winding the count up into a large number`);
      assert(Number.isSafeInteger(this.events), `execSettled settles the exec against the ${this.events} events the watch has counted, and the event stamp timingOf reads is taken on the same clock`);
      firstExecPending = Math.max(0, firstExecPending - 1);
    },
    activeExec() {
      assert(Number.isSafeInteger(firstExecPending), `activeExec reports ${firstExecPending} execs still open, and closeWatched compares that against zero to decide whether to sample before the sandbox goes away, so a count that is not a whole number would take that comparison to the wrong branch`);
      assert(Number.isSafeInteger(this.events), `activeExec reports the pending count alongside the ${this.events} events the watch counted, which is how the evidence ties an unfinished exec to the last thing the session streamed`);
      return firstExecPending;
    },
    line() {
      const stampedAt = now();
      assert(Number.isFinite(stampedAt), `line stamps the newest stream line at ${JSON.stringify(stampedAt)}, and timingOf measures the idle window from that stamp against the close, so a clock that is not a number would report the idle seconds as NaN`);
      assert(Number.isSafeInteger(this.events), `line stamps the newest stream line against the ${this.events} events counted on this watch, and timingOf reports both stamps to say which one the idle window ran from`);
      this.lastStreamAt = stampedAt;
    },
    event(event) {
      assert(typeof event === "object" || typeof event === "string" || event === null || event === undefined, `event counts the ${JSON.stringify(event)} the runner streamed, and the tool-call branch below reads event.type and event.name off it, so a value that is neither an object nor text would throw before the count is taken`);
      assert(Number.isSafeInteger(this.events), `event counts the ${this.events} events it has already taken on this watch, and evidenceFor writes that count out as the session's event total`);
      this.events++;
      this.lastEventAt = now();
      if (event?.type === "toolCall" && event.name) {
        this.lastToolCall = { name: String(event.name), args: String(event.args ?? ""), at: this.lastEventAt };
      }
    },
  };
}

function bounded(raw, max) {
  assert(Number.isSafeInteger(max), `bounded flattens ${typeof raw} into the ${max} character cap its caller names for one comment line, and a cap that is not an integer gives slice() an end it truncates to an arbitrary width`);
  assert(max >= 1, `bounded keeps the first ${max - 1} characters and appends an ellipsis, and a cap below 1 gives that slice a negative end which drops characters off the end instead of the front`);
  const text = String(raw ?? "").replace(/\s+/g, " ").trim();
  const capped = text.length > max ? `${text.slice(0, max - 1)}…` : text;
  assert(capped.length <= max, `bounded flattens ${JSON.stringify(raw ?? "")} into the ${capped.length} characters below, and the caller renders that as one comment line, so a line the cap failed to bound would print at the width of whatever the runner streamed`);
  return capped;
}

export function readingOf(snapshot) {
  assert(snapshot === null || snapshot === undefined || snapshot.agentFound === undefined || typeof snapshot.agentFound === "boolean", `readingOf reads agentFound ${JSON.stringify(snapshot?.agentFound)} out of the sample, and a truthy value that is not a boolean would report the agent as observed when the tree walk never saw it`);
  assert(snapshot === null || snapshot === undefined || snapshot.active === undefined || typeof snapshot.active === "boolean", `readingOf reads active ${JSON.stringify(snapshot?.active)} out of the sample, and a truthy value that is not a boolean would report descendants as still working on a tree that is idle`);
  if (!snapshot) return "unobserved";
  if (!snapshot.agentFound) return "agent-not-observed";
  if (snapshot.active) return "descendant-active";
  return "no-activity-observed";
}

export function evidenceFor({ watch, rejected, now = () => Date.now(), floor = null, ticket = null, mode = "ticket" } = {}) {
  if (!isWatchdogKill(rejected)) return null;
  const closedAt = watch?.closedAt ?? now();
  assert(Number.isFinite(closedAt), `evidenceFor files the kill at ${JSON.stringify(closedAt)}, and the three stamps it writes below are built with toISOString, which throws on a clock that is not a number`);
  assert(Number.isFinite(watch?.startedAt ?? closedAt), `evidenceFor opens the record with the session that began at ${JSON.stringify(watch?.startedAt)}, and toISOString refuses anything outside a time, so a watch stamped by a broken clock would fail the capture instead of reporting it`);
  const timing = timingOf(watch, closedAt);
  return {
    ticket: ticket === null ? null : Number(ticket),
    mode,
    at: new Date(closedAt).toISOString(),
    sessionStartedAt: new Date(watch?.startedAt ?? closedAt).toISOString(),
    iterationStartedAt: isoOf(timing.iterationStartedAt),
    baselineAt: isoOf(timing.baselineAt),
    lastLineAt: isoOf(timing.lastStreamAt),
    lastEventAt: isoOf(watch?.lastEventAt),
    closedAt: new Date(closedAt).toISOString(),
    idleSecs: timing.idleSecs,
    sinceStartSecs: timing.sinceStartSecs,
    idleTimeoutSecs: IDLE_TIMEOUT_SECS,
    rejection: bounded(rejected?.message ?? rejected, 240),
    lastToolCall: callOf(watch?.lastToolCall),
    reading: readingOf(watch?.snapshot),
    sampleError: watch?.sampleError ?? null,
    floor: floorOf(floor),
    processTree: watch?.snapshot ?? null,
    artifact: null,
  };
}

function isoOf(ms) {
  assert(ms === null || ms === undefined || Number.isFinite(ms), `isoOf renders the stamp ${JSON.stringify(ms)} for the evidence record, and toISOString throws on a stamp that is not a finite number of milliseconds`);
  assert(ms === null || ms === undefined || Math.abs(ms) <= 8.64e15, `isoOf renders ${ms} as a timestamp, and Date holds only the milliseconds within about 100 million days of the epoch, so a clock that overflows the range still throws`);
  return ms == null ? null : new Date(ms).toISOString();
}

function timingOf(watch, closedAt) {
  assert(Number.isFinite(closedAt), `timingOf measures the idle window against ${JSON.stringify(closedAt)}, and the seconds it reports are differences of that number against the watch's own stamps`);
  const lastStreamAt = watch?.lastStreamAt ?? null;
  assert(Number.isFinite(lastStreamAt ?? closedAt), `timingOf measures the idle window from the newest stream stamp ${JSON.stringify(lastStreamAt)}, and a stamp that is neither a number nor absent would report the idle seconds as NaN rather than as a time`);
  const iterationStartedAt = watch?.iterationStartedAt ?? null;
  let baselineAt = iterationStartedAt ?? lastStreamAt;
  if (lastStreamAt != null && iterationStartedAt != null && lastStreamAt >= iterationStartedAt) baselineAt = lastStreamAt;
  return {
    lastStreamAt,
    iterationStartedAt,
    baselineAt,
    idleSecs: baselineAt == null ? null : Math.max(0, Math.round((closedAt - baselineAt) / 10) / 100),
    sinceStartSecs: Math.round((closedAt - (watch?.startedAt ?? closedAt)) / 100) / 10,
  };
}

function callOf(call) {
  assert(call === null || call === undefined || typeof call === "object", `callOf copies the ${typeof call} the stream last reported as a tool call into the evidence, and the fields below are read off that record by watchdogNote to name what the session was doing`);
  assert(call === null || call === undefined || call.at === undefined || Number.isFinite(call.at), `callOf dates the tool call at ${JSON.stringify(call?.at)}, and new Date().toISOString() throws on a stamp that is not a number of milliseconds`);
  if (!call) return null;
  return { name: bounded(call.name, 40), args: bounded(call.args, 160), at: new Date(call.at).toISOString() };
}

function floorOf(floor) {
  if (!floor) return null;
  assert(typeof floor === "object", `floorOf copies ${JSON.stringify(floor)} into the evidence, and a floor that is not an object would file the kill with every one of the floor's readings undefined`);
  assert(floor.secs === undefined || Number.isFinite(floor.secs), `floorOf copies the floor's secs as ${JSON.stringify(floor.secs)}, and the comment reports that number to say how much idle time the guard allowed before the kill`);
  return {
    secs: floor.secs,
    p3Secs: floor.p3Secs,
    p4Secs: floor.p4Secs,
    wholeTreeSecs: floor.wholeTreeSecs,
    measurement: floor.measurement,
    arithmetic: floor.arithmetic,
  };
}

function stamp(at) {
  assert(at === null || at === undefined || typeof at === "string", `stamp names the artifact file after ${JSON.stringify(at)}, and the replace below reads the characters of that stamp, so a value that is not text would name a file after its own string form`);
  assert(at === null || at === undefined || !/[\\/]/.test(String(at)), `stamp names the artifact after ${JSON.stringify(at)}, which watchdogArtifactPath joins into .sandcastle/logs, and a separator in the stamp would file the capture outside that directory`);
  return String(at ?? new Date().toISOString()).replace(/[:.]/g, "-");
}

export function watchdogArtifactPath({ evidence, root }) {
  assert(typeof root === "string" && root.length > 0, `watchdogArtifactPath joins the evidence under ${JSON.stringify(root)}, and an empty root would file the capture in the sampler's working directory instead of the run's tree`);
  assert(evidence === null || evidence === undefined || typeof evidence === "object", `watchdogArtifactPath names the file for ${JSON.stringify(evidence)}, and it reads the ticket and the mode off that record to decide which of the two labels the name carries`);
  const label = evidence.ticket === null ? evidence.mode : `#${evidence.ticket}`;
  return join(root, ".sandcastle", "logs", `watchdog-${stamp(evidence.at)}-${label}.json`);
}

export function writeWatchdogArtifact({ root, evidence, now = () => Date.now() }) {
  assert(typeof root === "string" && root.length > 0, `writeWatchdogArtifact files the capture under ${JSON.stringify(root)} and hands back the path relative to it, and an empty root would file it in the sampler's working directory`);
  const writtenAt = now();
  assert(Number.isFinite(writtenAt), `writeWatchdogArtifact stamps the record at ${JSON.stringify(writtenAt)}, and toISOString throws on a clock that does not answer a number after the capture is already on disk`);
  const path = watchdogArtifactPath({ evidence, root });
  mkdirSync(join(root, ".sandcastle", "logs"), { recursive: true });
  const record = { ...evidence, writtenAt: new Date(writtenAt).toISOString() };
  writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`);
  return path.slice(root.length + 1);
}
