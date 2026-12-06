"use strict";
const { appendFileSync, readFileSync, readdirSync } = require("node:fs");
const { join, relative } = require("node:path");

const USER_HZ = 100;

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

const read = (path) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
};

const up = (pid) => {
  const stat = read(`/proc/${pid}/stat`);
  const startTicks = Number(stat.slice(stat.lastIndexOf(")") + 1).trim().split(/\s+/)[19]);
  const boot = Number(read("/proc/uptime").split(" ")[0]);
  if (!Number.isFinite(startTicks) || !Number.isFinite(boot)) return "?";
  return `${Math.max(0, Math.round(boot - startTicks / USER_HZ))}s`;
};

const childrenOf = (pid) => {
  const kids = new Set();
  let tids = [];
  try {
    tids = readdirSync(`/proc/${pid}/task`);
  } catch {
    return [];
  }
  for (const tid of tids) {
    for (const kid of read(`/proc/${pid}/task/${tid}/children`).split(/\s+/)) {
      if (kid) kids.add(kid);
    }
  }
  return [...kids];
};

const argvOf = (pid) => read(`/proc/${pid}/cmdline`).split("\0").filter(Boolean).join(" ") || "?";

const processTree = () => {
  const out = [];
  const walk = (pid, depth) => {
    for (const kid of childrenOf(pid)) {
      out.push(`${"  ".repeat(depth)}pid ${kid} up ${up(kid)} ${argvOf(kid).slice(0, 200)}`);
      walk(kid, depth + 1);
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
