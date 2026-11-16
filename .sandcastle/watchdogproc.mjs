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
  const text = String(raw ?? "").replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export function readUptime(procRoot) {
  const raw = readFileSync(join(procRoot, "uptime"), "utf8");
  const value = Number.parseFloat(raw.trim().split(/\s+/)[0]);
  if (!Number.isFinite(value)) throw new Error(`${procRoot}/uptime carries no numeric uptime`);
  return value;
}

export function parseStat(raw) {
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
  const out = {};
  for (const line of String(raw ?? "").split("\n")) {
    const m = /^(\w+):\s*(\d+)$/.exec(line.trim());
    if (m) out[m[1]] = Number.parseInt(m[2], 10);
  }
  return out;
}

export function readCmdline(path) {
  try {
    return readFileSync(path, "utf8").split("\0").filter(Boolean).join(" ").trim();
  } catch {
    return "";
  }
}

export function readCwd(path) {
  try {
    return readlinkSync(path);
  } catch {
    return null;
  }
}

function fdTarget(fdDir, name, errors) {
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
  try {
    const s = statSync(path);
    return s.isFile() ? s : null;
  } catch {
    return null;
  }
}

export function tailFile(path) {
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
