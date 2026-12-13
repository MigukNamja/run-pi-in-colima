import assert from "node:assert/strict";
import { appendFileSync, mkdirSync } from "node:fs";
import { arch, cpus, loadavg, platform } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const TELEMETRY_DIR_ENV = "SUITE_TELEMETRY_DIR";

const REPORTER_PATH = fileURLToPath(new URL("./suite-reporter.mjs", import.meta.url));

export const FILETRACE_PATH = fileURLToPath(new URL("./suite-filetrace.cjs", import.meta.url));

export const withFileTrace = (nodeOptions, dir) => {
  assert(typeof nodeOptions === "string", `withFileTrace concatenates the tracer preload onto NODE_OPTIONS, which guardNodeOptions builds by joining string parts; a non-string would coerce into the options node then reads as a flag it does not know`);
  assert(dir === undefined || dir === null || typeof dir === "string", `withFileTrace treats a truthy dir as telemetry-on and preloads the tracer; its callers pass the telemetry directory or null, and a value of another type would decide the preload on a value no caller passes`);
  return dir ? `${nodeOptions} --require ${FILETRACE_PATH}`.trim() : nodeOptions;
};

export function telemetryDir(env = process.env) {
  assert(env !== null && typeof env === "object", `telemetryDir reads ${typeof env} as its env; callers pass process.env, and indexing a non-object would throw before the runner knows where telemetry goes`);
  const raw = env[TELEMETRY_DIR_ENV];
  assert(raw === undefined || typeof raw === "string", `${TELEMETRY_DIR_ENV} is ${JSON.stringify(raw)}; telemetryDir resolves it into the directory the reporter and the waits recorder write, and resolve takes a string path — a value of another type would throw or resolve against the wrong base`);
  return raw ? resolve(raw) : null;
}

export function appendEvent(file, event) {
  assert(typeof file === "string" && file !== "", `appendEvent appends one JSON line to ${JSON.stringify(file)}; its callers join the telemetry directory with a fixed file name, and a path that is empty or not a string would fail the write for every event and the run would carry no telemetry`);
  assert(event !== null && typeof event === "object", `appendEvent spreads ${JSON.stringify(event)} into the stamped line; a non-object would spread as nothing or as characters, and the reader would get a line that is not the event`);
  const stamp = { t: new Date().toISOString(), platform: platform(), load1: Number(loadavg()[0].toFixed(2)) };
  appendFileSync(file, `${JSON.stringify({ ...stamp, ...event })}\n`);
}

export function reporterArgs(dir, shardName) {
  if (!dir) return [];
  assert(typeof dir === "string", `reporterArgs joins ${JSON.stringify(dir)} into each shard's ndjson path; test-parallel calls it only when telemetry resolved to a directory, and a non-string would make join throw before the shard spawns`);
  assert(typeof shardName === "string" && shardName !== "", `reporterArgs names each shard's file from shardName and the pid; the reader attributes a shard's events by that file, and an empty name would write the shard's verdicts under a name no reader can place`);
  const dest = join(dir, `${shardName}.${process.pid}.tests.ndjson`);
  return ["--test-reporter=tap", "--test-reporter-destination=stdout", `--test-reporter=${REPORTER_PATH}`, `--test-reporter-destination=${dest}`];
}

export function startRecorder(dir, header) {
  assert(dir === undefined || dir === null || typeof dir === "string", `startRecorder creates ${JSON.stringify(dir)} when telemetry is on and hands back a no-op recorder when it is not; callers pass telemetryDir's answer, a string or null`);
  assert(header !== null && typeof header === "object", `startRecorder spreads header into the run event it writes first; the telemetry tests read the header fields back off that line, and a non-object would spread into the line as nothing`);
  if (!dir) return { event: () => {} };
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "run.ndjson");
  const event = (e) => {
    assert(e !== null && typeof e === "object", `event merges ${JSON.stringify(e)} into the stamped telemetry line; a non-object would spread into the line as nothing and the event would land as a bare stamp`);
    assert(typeof e.ev === "string" && e.ev !== "", `every telemetry line names itself with ev; the reader filters the ndjson on ev, and a line without one is a verdict about nothing`);
    try {
      appendEvent(file, e);
    } catch {
      return;
    }
  };
  event({ ev: "run", node: process.version, arch: arch(), cpus: cpus().length, ...header });
  return { event };
}