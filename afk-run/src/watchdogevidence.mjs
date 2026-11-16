import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const IDLE_TIMEOUT_SECS = 600;

export function isWatchdogKill(raw) {
  return /idle for \d+ seconds|no output received/i.test(String(raw?.message ?? raw ?? ""));
}

export function streamWatch({ now = () => Date.now() } = {}) {
  let firstExecPending = 0;
  return {
    startedAt: now(),
    iterationStartedAt: now(),
    lastStreamAt: null,
    lastEventAt: null,
    lastToolCall: null,
    closedAt: null,
    snapshot: null,
    sampleError: null,
    events: 0,
    execStarted() {
      firstExecPending++;
      this.iterationStartedAt = this.iterationStartedAt ?? now();
    },
    execSettled() {
      firstExecPending = Math.max(0, firstExecPending - 1);
    },
    activeExec() {
      return firstExecPending;
    },
    line() {
      this.lastStreamAt = now();
    },
    event(event) {
      this.events++;
      this.lastEventAt = now();
      if (event?.type === "toolCall" && event.name) {
        this.lastToolCall = { name: String(event.name), args: String(event.args ?? ""), at: this.lastEventAt };
      }
    },
  };
}

function bounded(raw, max) {
  const text = String(raw ?? "").replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export function readingOf(snapshot) {
  if (!snapshot) return "unobserved";
  if (!snapshot.agentFound) return "agent-not-observed";
  if (snapshot.active) return "descendant-active";
  return "no-activity-observed";
}

export function evidenceFor({ watch, rejected, now = () => Date.now(), floor = null, ticket = null, mode = "ticket" } = {}) {
  if (!isWatchdogKill(rejected)) return null;
  const closedAt = watch?.closedAt ?? now();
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
  return ms == null ? null : new Date(ms).toISOString();
}

function timingOf(watch, closedAt) {
  const lastStreamAt = watch?.lastStreamAt ?? null;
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
  if (!call) return null;
  return { name: bounded(call.name, 40), args: bounded(call.args, 160), at: new Date(call.at).toISOString() };
}

function floorOf(floor) {
  if (!floor) return null;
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
  return String(at ?? new Date().toISOString()).replace(/[:.]/g, "-");
}

export function watchdogArtifactPath({ evidence, root }) {
  const label = evidence.ticket === null ? evidence.mode : `#${evidence.ticket}`;
  return join(root, ".sandcastle", "logs", `watchdog-${stamp(evidence.at)}-${label}.json`);
}

export function writeWatchdogArtifact({ root, evidence, now = () => Date.now() }) {
  const path = watchdogArtifactPath({ evidence, root });
  mkdirSync(join(root, ".sandcastle", "logs"), { recursive: true });
  const record = { ...evidence, writtenAt: new Date(now()).toISOString() };
  writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`);
  return path.slice(root.length + 1);
}
