import { appendFileSync, mkdirSync } from "node:fs";
import { arch, cpus, loadavg, platform } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const TELEMETRY_DIR_ENV = "SUITE_TELEMETRY_DIR";

const REPORTER_PATH = fileURLToPath(new URL("./suite-reporter.mjs", import.meta.url));

const FILETRACE_PATH = fileURLToPath(new URL("./suite-filetrace.cjs", import.meta.url));

export const withFileTrace = (nodeOptions, dir) => (dir ? `${nodeOptions} --require ${FILETRACE_PATH}`.trim() : nodeOptions);

export function telemetryDir(env = process.env) {
  const raw = env[TELEMETRY_DIR_ENV];
  return raw ? resolve(raw) : null;
}

export function stamp() {
  return { t: new Date().toISOString(), platform: platform(), load1: Number(loadavg()[0].toFixed(2)) };
}

export function appendEvent(file, event) {
  appendFileSync(file, `${JSON.stringify({ ...stamp(), ...event })}\n`);
}

export function reporterArgs(dir, shardName) {
  if (!dir) return [];
  const dest = join(dir, `${shardName}.${process.pid}.tests.ndjson`);
  return ["--test-reporter=tap", "--test-reporter-destination=stdout", `--test-reporter=${REPORTER_PATH}`, `--test-reporter-destination=${dest}`];
}

export function startRecorder(dir, header) {
  if (!dir) return { event: () => {} };
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "run.ndjson");
  const event = (e) => {
    try {
      appendEvent(file, e);
    } catch {
      return;
    }
  };
  event({ ev: "run", node: process.version, arch: arch(), cpus: cpus().length, runId: process.env.GITHUB_RUN_ID ?? null, ...header });
  return { event };
}
