import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONTAINER_MEMORY, CONTAINER_MEMORY_BYTES, STATS_FORMAT, startVmGuard } from "../../src/vmguard.mjs";

export const ID = "0123456789abcdef";
export const STATS_LINE = `${ID}|sandcastle-0123456789abcdef|1.2GiB / 6GiB|30.00%|12.34%|42`;

const baselineMemory = (state, id) => (typeof state.memory === "function" ? state.memory(id) : state.memory);

const DOCKER_HANDLERS = {
  "ps --quiet": (_args, state) => {
    if (state.psError) return { status: 1, stdout: "", stderr: state.psError };
    return { status: 0, stdout: state.ids.map((id) => `${id}\n`).join(""), stderr: "" };
  },
  "inspect --format": (args, state) => {
    if (state.inspectError) return { status: 1, stdout: "", stderr: state.inspectError };
    const id = args.at(-1);
    const value = state.updated.has(id) ? CONTAINER_MEMORY_BYTES : baselineMemory(state, id);
    return { status: 0, stdout: `${value}\n`, stderr: "" };
  },
  "update --memory": (args, state) => {
    if (state.updateError) return { status: 1, stdout: "", stderr: state.updateError };
    state.updated.add(args.at(-1));
    return { status: 0, stdout: "", stderr: "" };
  },
  "stats --no-stream": (_args, state) => {
    if (state.statsError) return { status: 1, stdout: "", stderr: state.statsError };
    return { status: 0, stdout: (state.stats ?? `${STATS_LINE}\n`), stderr: "" };
  },
};

export function fakeDockerd(overrides = {}) {
  const calls = [];
  assert(typeof overrides === "object" && overrides !== null, `the fake dockerd was given ${JSON.stringify(overrides)} as the state it should answer with, so every docker call would be answered from a state nobody built`);
  const state = { ids: [ID], memory: 0, updated: new Set(), ...overrides };
  const run = (args) => {
    calls.push(args);
    const handle = DOCKER_HANDLERS[`${args[0]} ${args[1] ?? ""}`.trim()];
    if (!handle) return { status: 1, stdout: "", stderr: `unexpected docker call: ${args.join(" ")}` };
    return handle(args, state);
  };
  return { run, calls, state };
}

export function startGuard(docker, logPath, extra = {}) {
  return startVmGuard({ network: "net", logPath, run: docker.run, warn: () => {}, ...extra });
}

export function withLog(fn) {
  const dir = mkdtempSync(join(tmpdir(), "vmguard-test-"));
  const cleanup = () => rmSync(dir, { recursive: true, force: true });
  let result;
  try {
    result = fn(join(dir, "logs", "vmguard.jsonl"), dir);
  } catch (error) {
    cleanup();
    throw error;
  }
  if (result && typeof result.then === "function") {
    return result.then((value) => { cleanup(); return value; }, (error) => { cleanup(); throw error; });
  }
  cleanup();
  return result;
}

export function readRecords(logPath) {
  try {
    return readFileSync(logPath, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}
