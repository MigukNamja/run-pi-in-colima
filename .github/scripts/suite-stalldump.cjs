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

const psBudgetMs = () => Math.min(10000, Math.max(1000, deadlineMs() - stallMs()));

const processTree = () => {
  const ps = spawnSync("ps", ["-A", "-o", "pid=,ppid=,etime=,args="], { encoding: "utf8", timeout: psBudgetMs(), maxBuffer: 32 * 1024 * 1024 });
  if (ps.status !== 0) return `(ps unavailable${ps.error && ps.error.code ? `: ${ps.error.code}` : ""})`;
  const rows = ps.stdout.split("\n").filter(Boolean).map((l) => l.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/)).filter(Boolean);
  const kids = new Map();
  for (const [, pid, ppid, etime, args] of rows) {
    const siblings = kids.get(ppid);
    if (siblings) siblings.push({ pid, etime, args });
    else kids.set(ppid, [{ pid, etime, args }]);
  }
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
  const head = [
    `suite-stalldump: ${file} (pid ${process.pid}) still running after ${Math.round(ms / 1000)}s, deadline ${Math.round(deadlineMs() / 1000)}s`,
    `suite-stalldump: active resources: ${resources}`,
    "suite-stalldump: process tree:",
  ].join("\n") + "\n";
  process.stderr.write(head);
  const tree = `${processTree()}\n`;
  process.stderr.write(tree);
  const dir = process.env.SUITE_TELEMETRY_DIR;
  if (dir) {
    try {
      appendFileSync(join(dir, "stalldump.log"), head + tree);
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
