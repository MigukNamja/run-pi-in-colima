/**
 * Seam: bin/modelsup.sh with its bin/lib/modelsuplib topic modules — the
 * supervisor's fixture harness. Everything environment-shaped the wrapper
 * reaches for is injected here: the clock, sleep, the notifier, the probe and
 * the start command, so the suites run with no Mac, no launchd, no osascript
 * and no model present.
 */

import { mkdtempSync, mkdirSync, rmSync, writeFileSync, chmodSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn, spawnSync } from "node:child_process";

const ROOT = resolve(import.meta.dirname, "..", "..", "..", "..");
export const ENTRY = join(ROOT, "bin", "modelsup.sh");

export const writeScript = (path, body) => {
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
};

export const fixture = () => {
  const dir = mkdtempSync(join(tmpdir(), "modelsup-"));
  mkdirSync(join(dir, "work"));
  return dir;
};

export const dispose = (dir) => rmSync(dir, { recursive: true, force: true });

export const withFixture = async (fn) => {
  const dir = fixture();
  try {
    return await fn(dir, harness(dir));
  } finally {
    dispose(dir);
  }
};

export const read = (path) => (existsSync(path) ? readFileSync(path, "utf8") : "");

export const stateOf = (dir) => {
  const out = {};
  for (const line of read(join(dir, "work", "state")).split("\n")) {
    const at = line.indexOf("=");
    if (at > 0) out[line.slice(0, at)] = line.slice(at + 1);
  }
  return out;
};

export const noticesOf = (dir) =>
  read(join(dir, "work", "notices"))
    .split("\n")
    .filter(Boolean)
    .map((line) => line.split("|")[0]);

export const probeStub = (work, verdicts) => {
  const count = join(work, "probe-count");
  const path = join(work, "probe");
  const list = verdicts.join(" ");
  writeScript(
    path,
    `n=$(cat ${count})
n=$((n + 1))
echo "$n" > ${count}
total=$(echo ${list} | wc -w)
at=$n
[ "$at" -gt "$total" ] && at=$total
exit $(echo ${list} | cut -d" " -f$at)`,
  );
  return `sh ${path}`;
};

export const startStub = (work, body) => {
  const started = join(work, "started");
  writeScript(join(work, "start"), `echo "start $$" >> ${started}\n${body}`);
  return `sh ${join(work, "start")}`;
};

export const harness = (dir, options = {}) => {
  const work = join(dir, "work");
  const clockPath = join(work, "clock");
  writeFileSync(clockPath, String(options.clock ?? 1000));
  writeFileSync(join(work, "probe-count"), "0");
  const delays = join(work, "delays");
  writeScript(
    join(work, "sleep"),
    `printf '%s\\n' "$1" >> ${delays}\nc=$(cat ${clockPath} 2>/dev/null || echo 0)\necho $((c + ${options.step ?? 60})) > ${clockPath}`,
  );
  const notices = join(work, "notices");
  const env = {
    PATH: process.env.PATH,
    HOME: dir,
    MODESUP_STATE_FILE: join(work, "state"),
    MODESUP_LOG: join(work, "log"),
    MODESUP_NOTIFY_CMD: `printf '%s|%s\\n' "$1" "$2" >> ${notices}`,
    MODESUP_SLEEP_CMD: join(work, "sleep"),
    MODESUP_NOW_CMD: `cat ${clockPath}`,
    MODESUP_PROBE_CMD: options.probe ?? `exit 0`,
    MODESUP_START_CMD: options.start ?? `sleep 300`,
    MODESUP_START_DELAY_S: String(options.startDelay ?? 0),
    MODESUP_MAX_LOOPS: String(options.loops ?? 3),
    ...(options.env ?? {}),
  };
  return { dir, work, clockPath, notices, delays, env };
};

export const run = (env, service = "splash", timeout = 60000) =>
  spawnSync("bash", [ENTRY, service], { env, encoding: "utf8", timeout });

export const spawnWrapper = (env, service = "splash") => spawn("bash", [ENTRY, service], { env });

export const pidOf = (work) => Number(read(join(work, "started")).trim().split("\n")[0]?.split(" ")[1] ?? 0);

export const waitFor = async (fn, ms = 15000) => {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const value = fn();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 50));
  }
  return null;
};
