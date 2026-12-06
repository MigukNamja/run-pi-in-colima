"use strict";
const { spawnSync } = require("node:child_process");
const { appendFileSync } = require("node:fs");
const { join, relative } = require("node:path");

const DEFAULT_TIMEOUT_MS = 120000;
const entry = process.argv[1] || "";

const deadlineMs = () => {
  const raw = Number(process.env.SUITE_TEST_TIMEOUT_MS);
  return Number.isInteger(raw) && raw > 0 ? raw : DEFAULT_TIMEOUT_MS;
};

const stallMs = () => {
  const raw = Number(process.env.SUITE_STALLDUMP_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : Math.round((deadlineMs() * 5) / 6);
};

const processTree = () => {
  const ps = spawnSync("ps", ["-A", "-o", "pid=,ppid=,etime=,args="], { encoding: "utf8", timeout: 5000, maxBuffer: 32 * 1024 * 1024 });
  if (ps.status !== 0) return "(ps unavailable)";
  const rows = ps.stdout.split("\n").filter(Boolean).map((l) => l.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/)).filter(Boolean);
  const kids = new Map();
  for (const [, pid, ppid, etime, args] of rows) kids.set(ppid, [...(kids.get(ppid) || []), { pid, etime, args }]);
  const out = [];
  const walk = (pid, depth) => {
    for (const k of kids.get(pid) || []) {
      out.push(`${"  ".repeat(depth)}pid ${k.pid} up ${k.etime} ${k.args.slice(0, 200)}`);
      walk(k.pid, depth + 1);
    }
  };
  walk(String(process.pid), 1);
  return out.length ? out.join("\n") : "  (no child processes)";
};

const dump = (file, ms) => {
  const resources = process.getActiveResourcesInfo ? process.getActiveResourcesInfo().join(",") : "n/a";
  const text = [
    `suite-stalldump: ${file} (pid ${process.pid}) still running after ${Math.round(ms / 1000)}s, deadline ${Math.round(deadlineMs() / 1000)}s`,
    `suite-stalldump: active resources: ${resources}`,
    "suite-stalldump: process tree:",
    processTree(),
    "",
  ].join("\n");
  process.stderr.write(text);
  const dir = process.env.SUITE_TELEMETRY_DIR;
  if (dir) {
    try {
      appendFileSync(join(dir, "stalldump.log"), text);
    } catch {
      return;
    }
  }
};

if (process.env.NODE_TEST_CONTEXT && entry.endsWith(".test.mjs")) {
  const file = relative(process.cwd(), entry);
  const ms = stallMs();
  setTimeout(() => dump(file, ms), ms).unref();
}
