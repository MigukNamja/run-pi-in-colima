import assert from "node:assert/strict";
import { closeSync, openSync, readFileSync, readdirSync, readlinkSync, readSync, statSync } from "node:fs";
import { join } from "node:path";

export const DEFAULT_SAMPLE_MS = 1200;
export const DEFAULT_LOOKBACK_MS = 300_000;
export const DEFAULT_HZ = 100;
export const MAX_PROCESSES = 80;
export const MAX_FILES = 3;
export const MAX_TAIL_LINES = 20;
export const MAX_TAIL_CHARS = 4000;
export const MAX_CMD_CHARS = 240;
export const MAX_ERRORS = 12;
export const MAX_SCAN_ENTRIES = 20_000;
export const TAIL_BYTES = 8192;

export const SKIP_DIRS = new Set([".git", "node_modules", "coverage", "dist"]);

export function bounded(raw, max) {
  assert(Number.isSafeInteger(max), `bounded flattens ${typeof raw} into the ${max} character cap its caller names for one comment line, and a cap that is not an integer gives slice() an end it truncates to an arbitrary width`);
  assert(max >= 1, `bounded keeps the first ${max - 1} characters and appends an ellipsis, and a cap below 1 gives that slice a negative end which drops characters off the end instead of the front`);
  const text = String(raw ?? "").replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export function readUptime(procRoot) {
  assert(typeof procRoot === "string" && procRoot.length > 0, `readUptime reads the boot clock out of ${JSON.stringify(procRoot)}/uptime, and an empty proc root would resolve to the sampler's own directory instead of the container's`);
  const raw = readFileSync(join(procRoot, "uptime"), "utf8");
  const value = Number.parseFloat(raw.trim().split(/\s+/)[0]);
  if (!Number.isFinite(value)) throw new Error(`${procRoot}/uptime carries no numeric uptime`);
  assert(value >= 0, `readUptime parsed ${value} seconds out of ${procRoot}/uptime, and processOf subtracts each process's starttime from it, so a negative reading would date every process before the boot`);
  return value;
}

export function parseStat(raw) {
  assert(raw === undefined || typeof raw === "string", `parseStat splits ${typeof raw} on the parentheses around the comm field, and processOf hands it the text of /proc/<pid>/stat`);
  assert(Number.isSafeInteger(String(raw ?? "").length), `parseStat reads ${JSON.stringify(raw)} for the twenty fields past the comm, and the state, ppid and start-time indexes below are positional, so a record with no fields past the comm would date the process at the boot`);
  const text = String(raw ?? "");
  const open = text.indexOf("(");
  const close = text.lastIndexOf(")");
  if (open < 0 || close <= open) return null;
  const comm = text.slice(open + 1, close);
  const rest = text.slice(close + 1).trim().split(/\s+/);
  if (rest.length < 20) return null;
  const pid = Number.parseInt(text.slice(0, open).trim(), 10);
  if (!Number.isFinite(pid)) return null;
  const state = rest[0];
  const ppid = Number.parseInt(rest[1], 10);
  const utime = Number.parseFloat(rest[11]);
  const stime = Number.parseFloat(rest[12]);
  const starttime = Number.parseFloat(rest[19]);
  if (![ppid, utime, stime, starttime].every(Number.isFinite)) return null;
  return { pid, comm, state, ppid, utime, stime, starttime, cpuTicks: utime + stime };
}

export function parseIo(raw) {
  assert(raw === undefined || typeof raw === "string", `parseIo reads ${typeof raw} for the "name: value" lines of /proc/<pid>/io, and processOf hands it the text of that file`);
  assert(raw === null || typeof raw === "object" || raw === "" || raw.length > 0, `parseIo builds the byte counters processOf reports as write_bytes and read_bytes out of ${JSON.stringify(raw)}, and a record with no matching line leaves those counters absent rather than zero`);
  const out = {};
  for (const line of String(raw ?? "").split("\n")) {
    const m = /^(\w+):\s*(\d+)$/.exec(line.trim());
    if (m) out[m[1]] = Number.parseInt(m[2], 10);
  }
  return out;
}

export function readCmdline(dir) {
  assert(typeof dir === "string" && dir.length > 0, `readCmdline reads the ${JSON.stringify(dir)}/cmdline argv file of one process, and an empty directory would resolve to the sampler's own cwd and read a file of the host's tree as the process's argv`);
  assert(typeof dir === "string" && dir.split("/").length > 1, `readCmdline reads the ${JSON.stringify(dir)}/cmdline argv file of one process, which readProcesses joins under the proc root, and a directory that collapses to a bare name would resolve against the sampler's own cwd and read a file of the host's tree as the process's argv`);
  try {
    return readFileSync(join(dir, "cmdline"), "utf8").split("\0").filter(Boolean).join(" ").trim();
  } catch {
    return "";
  }
}

export function readCwd(path) {
  assert(typeof path === "string" && path.length > 0, `readCwd resolves ${JSON.stringify(path)}, and an empty path would resolve to the pid directory rather than to the directory the process is working in`);
  assert(typeof path === "string" && path.split("/").length > 1, `readCwd resolves ${JSON.stringify(path)}, which processOf joins under the proc root, and a bare name would resolve against the sampler's own cwd and record that directory as the process's`);
  try {
    return readlinkSync(path);
  } catch {
    return null;
  }
}

function fdTarget(fdDir, name, errors) {
  assert(typeof fdDir === "string" && fdDir.length > 0, `fdTarget resolves the descriptor ${JSON.stringify(name)} under ${JSON.stringify(fdDir)}, and an empty fd directory would resolve the descriptor name against the sampler's own cwd and record it as an open file`);
  assert(Array.isArray(errors), `fdTarget appends what it could not resolve to ${typeof errors}, and readFdTargets hands through the one errors list sampleTree caps at ${MAX_ERRORS} entries`);
  try {
    const target = readlinkSync(join(fdDir, name));
    if (!target.startsWith("/")) return null;
    if (/^\/(proc|sys|dev)\//.test(target)) return null;
    return target;
  } catch (e) {
    if (errors.length < MAX_ERRORS) errors.push(`fd ${name}: ${e?.code ?? e?.message ?? e}`);
    return null;
  }
}

export function readFdTargets(fdDir, errors) {
  assert(Array.isArray(errors), `readFdTargets appends unresolvable descriptors to ${typeof errors}, and processOf passes through the one list sampleTree builds and caps`);
  assert(typeof fdDir === "string" && fdDir.length > 0, `readFdTargets lists the descriptors under ${JSON.stringify(fdDir)}, and an empty fd directory would list the sampler's cwd and report its files as the process's open files`);
  let names;
  try {
    names = readdirSync(fdDir);
  } catch {
    return [];
  }
  const targets = [];
  for (const name of names) {
    const target = fdTarget(fdDir, name, errors);
    if (target) targets.push(target);
  }
  return [...new Set(targets)].slice(0, 12);
}

export function statSafe(path) {
  assert(typeof path === "string" && path.length > 0, `statSafe stats ${JSON.stringify(path)}, and an empty path would resolve to the process's working directory and report it as an open file`);
  assert(path === undefined || path === "" || path.includes("/"), `statSafe stats ${JSON.stringify(path)}, which fdRecord and scannedEntry join under the tree it walks, and a bare name would resolve against the sampler's cwd and stat a file that is not the one the process holds`);
  try {
    const s = statSync(path);
    return s.isFile() ? s : null;
  } catch {
    return null;
  }
}

export function tailFile(path) {
  assert(typeof path === "string" && path.length > 0, `tailFile reads the end of ${JSON.stringify(path)}, and an empty path would open the sampler's working directory and tail nothing it can name`);
  assert(typeof path !== "string" || path.length > 1, `tailFile opens ${JSON.stringify(path)} to read its last ${TAIL_BYTES} bytes, and a path of one character resolves to a directory root that opens but reads as nothing`);
  let fd;
  try {
    const size = statSafe(path)?.size ?? 0;
    if (size === 0) return [];
    const start = Math.max(0, size - TAIL_BYTES);
    fd = openSync(path, "r");
    const buf = Buffer.alloc(size - start);
    readSync(fd, buf, 0, buf.length, start);
    const lines = buf.toString("utf8").split("\n");
    if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
    const tail = lines.slice(-MAX_TAIL_LINES).map((line) => bounded(line, 300));
    const text = tail.join("\n");
    return text.length > MAX_TAIL_CHARS ? [text.slice(-MAX_TAIL_CHARS)] : tail;
  } catch {
    return [];
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
