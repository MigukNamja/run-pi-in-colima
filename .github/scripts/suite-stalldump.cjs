"use strict";
const { strict: assert } = require("node:assert");
const { appendFileSync, readFileSync, readdirSync } = require("node:fs");
const { join, relative } = require("node:path");

const USER_HZ = 100;
const DEFAULT_TIMEOUT_MS = 300000;
const STALL_NUMERATOR = 5;
const STALL_DENOMINATOR = 6;
const ARGV_CHARS = 200;
const START_FIELD = 19;
const PROC_ROOT = "/proc";
const PID_RE = /^\d+$/;
const STATE_RE = /^[A-Za-z]$/;
const UNKNOWN = "?";
const NO_RESOURCES = "n/a";
const NO_CHILDREN = "  (no child processes)";
const entry = process.argv[1] || "";

const stallOf = (deadline) => {
  assert(Number.isInteger(deadline) && deadline > 0, `the ${deadline}ms deadline has no 5/6 point; the stall threshold works from a positive whole deadline`);
  const ms = Math.round((deadline * STALL_NUMERATOR) / STALL_DENOMINATOR);
  assert(ms <= deadline, `a ${deadline}ms deadline stalls at ${ms}ms; the 5/6 point must land at or before the deadline, or the dump fires after the kill`);
  return ms;
};

const deadlineMs = () => {
  const raw = Number(process.env.SUITE_TEST_TIMEOUT_MS);
  const ms = Number.isInteger(raw) && raw > 0 ? raw : DEFAULT_TIMEOUT_MS;
  assert(Number.isInteger(ms) && ms > 0, `the suite deadline resolved to ${ms}ms from SUITE_TEST_TIMEOUT_MS=${JSON.stringify(process.env.SUITE_TEST_TIMEOUT_MS)}; the deadline handed to node's --test-timeout is a positive whole number of milliseconds`);
  assert(ms === raw || ms === DEFAULT_TIMEOUT_MS, `the suite deadline resolved to ${ms}ms, which is neither what SUITE_TEST_TIMEOUT_MS set nor the ${DEFAULT_TIMEOUT_MS}ms default`);
  return ms;
};

const stallMs = () => {
  const deadline = deadlineMs();
  const point = stallOf(deadline);
  const raw = Number(process.env.SUITE_STALLDUMP_MS);
  const ms = Number.isFinite(raw) && raw > 0 ? raw : point;
  assert(Number.isFinite(ms) && ms > 0, `the stall threshold resolved to ${ms}ms from SUITE_STALLDUMP_MS=${JSON.stringify(process.env.SUITE_STALLDUMP_MS)}; the dump must fire before the deadline kills the run`);
  assert(ms === raw || ms === point, `the stall threshold resolved to ${ms}ms, which is neither what SUITE_STALLDUMP_MS set nor the ${point}ms 5/6 point of the ${deadline}ms deadline`);
  return ms;
};

const read = (rel) => {
  assert(typeof rel === "string" && rel.length > 0, `the proc read asked for ${JSON.stringify(rel)}; every read names the file under ${PROC_ROOT} it wants`);
  assert(!rel.split("/").includes(".."), `the proc read asked for ${rel}, which walks above ${PROC_ROOT}; it names a file beneath it`);
  try {
    const file = join(PROC_ROOT, rel);
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
};

const bootSeconds = () => {
  const text = read("uptime");
  const raw = text.split(" ")[0];
  const boot = Number(raw);
  assert(text === "" || raw.length > 0, `/proc/uptime opened with ${JSON.stringify(text)}; its first field is the uptime in seconds`);
  assert(Number.isNaN(boot) || boot >= 0, `/proc/uptime opened at ${boot}s; an uptime is a non-negative number of seconds, or the read answered nothing`);
  return boot;
};

const up = (pid, boot) => {
  const stat = read(`${pid}/stat`);
  const fields = stat.slice(stat.lastIndexOf(")") + 1).trim().split(/\s+/);
  const startTicks = Number(fields[START_FIELD]);
  if (!Number.isFinite(startTicks) || !Number.isFinite(boot)) return UNKNOWN;
  assert(stat !== "" && fields.length > START_FIELD, `/proc/${pid}/stat carried ${fields.length} fields after the comm; the start time lives at field ${START_FIELD}`);
  assert(STATE_RE.test(fields[0]), `/proc/${pid}/stat opens after the comm with the state ${JSON.stringify(fields[0])}; proc reports one letter for the process state there`);
  return `${Math.max(0, Math.round(boot - startTicks / USER_HZ))}s`;
};

const childrenOf = (pid) => {
  assert(PID_RE.test(pid), `the children of ${JSON.stringify(pid)} were asked for; proc names a process by a decimal pid`);
  const kids = new Set();
  let tids = [];
  try {
    tids = readdirSync(join(PROC_ROOT, pid, "task"));
  } catch {
    return [];
  }
  assert(tids.every((tid) => PID_RE.test(tid)), `/proc/${pid}/task listed ${JSON.stringify(tids)}; every entry is a thread id`);
  for (const tid of tids) {
    const listed = read(`${pid}/task/${tid}/children`).split(/\s+/);
    assert(listed.every((kid) => kid === "" || PID_RE.test(kid)), `/proc/${pid}/task/${tid}/children listed ${JSON.stringify(listed)}; every entry is a pid`);
    for (const kid of listed) {
      if (kid) kids.add(kid);
    }
  }
  const out = [...kids];
  assert(out.every((kid) => PID_RE.test(kid) && kid !== pid), `the ${kids.size} children of pid ${pid} listed ${JSON.stringify(out)}; each is a decimal pid and none of them is its parent`);
  return out;
};

const argvOf = (pid, limit) => {
  assert(PID_RE.test(pid) && Number.isInteger(limit) && limit > 0, `pid ${JSON.stringify(pid)} was asked for ${JSON.stringify(limit)} characters of its command line; the dump truncates to a positive whole number`);
  const text = read(`${pid}/cmdline`);
  assert(text === "" || text.endsWith("\0"), `/proc/${pid}/cmdline ended with ${JSON.stringify(text.slice(-1))}; a process ends its argv with a NUL`);
  const args = text.split("\0").filter(Boolean);
  const joined = args.join(" ");
  const shown = joined.length > limit ? joined.slice(0, limit) : joined || UNKNOWN;
  assert(shown.length <= limit, `pid ${pid} shows a ${shown.length}-character command line under the ${limit}-character limit`);
  return shown;
};

const darwinBackend = process.platform === "darwin" ? require("./suite-stalldump-darwin.cjs") : null;
const treeBackend = darwinBackend || { bootSeconds, up, childrenOf, argvOf };
assert(["bootSeconds", "childrenOf", "up", "argvOf"].every((name) => typeof treeBackend[name] === "function"), `the ${process.platform} tree backend does not provide the four readers the walk calls, so the stall dump would report a tree it cannot build`);

const processTree = () => {
  const boot = treeBackend.bootSeconds();
  const out = [];
  const walk = (pid, depth) => {
    assert(PID_RE.test(pid), `the walk entered ${JSON.stringify(pid)}; every step names a decimal pid proc lists`);
    assert(Number.isInteger(depth) && depth > 0, `the walk entered pid ${pid} at depth ${depth}; every step sits one level below the dumped process`);
    const indent = "  ".repeat(depth);
    for (const kid of treeBackend.childPidsOf(pid)) {
      out.push(`${indent}pid ${kid} up ${treeBackend.up(kid, boot)} ${treeBackend.argvOf(kid, ARGV_CHARS)}`);
      walk(kid, depth + 1);
    }
  };
  walk(String(process.pid), 1);
  const tree = out.length ? out.join("\n") : NO_CHILDREN;
  assert(out.length > 0 || tree === NO_CHILDREN, `the walk of pid ${process.pid} collected ${out.length} lines and rendered ${JSON.stringify(tree)}; an empty tree names the empty case`);
  assert(out.every((line) => line.startsWith("  ")), `the ${out.length} lines of the tree of pid ${process.pid} are all indented; the tree starts one level below the dumped process`);
  return tree;
};

const activeResources = () => {
  if (!process.getActiveResourcesInfo) return NO_RESOURCES;
  const info = process.getActiveResourcesInfo();
  assert(Array.isArray(info), `node answered ${typeof info} for its active resources; the dump reads them as an array of names`);
  assert(info.every((name) => typeof name === "string" && name.length > 0), `pid ${process.pid} reports ${JSON.stringify(info)} among its active resources; every one is a name`);
  return info.join(",");
};

const dump = (file, ms) => {
  assert(typeof file === "string" && file.length > 0, `the stall dump names ${JSON.stringify(file)}; it reports the test file that stopped answering`);
  assert(Number.isFinite(ms) && ms > 0, `the stall dump fired at ${ms}ms; the threshold that fired it is a positive number of milliseconds`);
  const head = [
    `suite-stalldump: ${file} (pid ${process.pid}) still running after ${Math.round(ms / 1000)}s, deadline ${Math.round(deadlineMs() / 1000)}s`,
    `suite-stalldump: active resources: ${activeResources()}`,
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
