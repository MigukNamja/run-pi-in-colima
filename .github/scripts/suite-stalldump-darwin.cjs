"use strict";
const { strict: assert } = require("node:assert");
const { spawnSync } = require("node:child_process");
const { argvShown } = require("./suite-stalldump-argv.cjs");

const PS = "/bin/ps";
const PID_RE = /^\d+$/;
const ROW_RE = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/;
const ELAPSED_RE = /^[0-9]+(-[0-9]+)?(:[0-9]+){1,2}$/;
const UNKNOWN = "?";
const BOOT_SENTINEL = 0;
let table;

const parseRows = (text) => {
  assert(typeof text === "string", `the darwin table was handed ${typeof text}; ps output is read as text`);
  const lines = text.split("\n").filter((line) => line.trim().length > 0);
  const bad = lines.filter((line) => !ROW_RE.test(line));
  assert(bad.length === 0, `ps returned ${bad.length} of ${lines.length} rows without pid, ppid, etime and command; the first is ${JSON.stringify((bad[0] || "").slice(0, 60))}`);
  const seen = new Set();
  const rows = lines.map((line) => {
    const fields = ROW_RE.exec(line);
    assert(!seen.has(fields[1]), `ps listed pid ${fields[1]} twice; a repeated row would dump the same child twice`);
    seen.add(fields[1]);
    return { pid: fields[1], ppid: fields[2], elapsed: fields[3], argv: fields[4] };
  });
  assert(rows.every((row) => PID_RE.test(row.pid) && PID_RE.test(row.ppid)), `the ${rows.length} parsed rows carry pid and ppid as decimal numbers`);
  return rows;
};

const psRows = () => {
  if (table) return table;
  const run = spawnSync(PS, ["-A", "-ww", "-o", "pid=,ppid=,etime=,command="], { encoding: "utf8" });
  const out = typeof run.stdout === "string" ? run.stdout : "";
  assert(!run.error, `${PS} could not be run (${run.error ? run.error.message : "no error given"}); the darwin tree is built from one full ps table`);
  assert(out.length > 0, `${PS} answered nothing at all; an empty table reads as a machine with no processes`);
  table = parseRows(out);
  return table;
};

const elapsedSeconds = (text) => {
  assert(ELAPSED_RE.test(text), `ps reported ${JSON.stringify(text)} as etime; darwin writes [dd-][hh:]mm:ss of digits`);
  const parts = (text.includes("-") ? text.split("-")[1] : text).split(":").map(Number);
  const days = text.includes("-") ? Number(text.split("-")[0]) : 0;
  assert(parts.length === 2 || parts.length === 3, `etime ${JSON.stringify(text)} split into ${parts.length} clock parts; ps writes mm:ss or hh:mm:ss`);
  const clock = parts.length === 3 ? parts : [0, parts[0], parts[1]];
  assert(Number.isInteger(days) && days >= 0 && clock.every((n) => Number.isInteger(n) && n >= 0), `etime ${JSON.stringify(text)} decoded to ${days} days and ${JSON.stringify(clock)}; every part is a non-negative whole number`);
  return days * 86400 + clock[0] * 3600 + clock[1] * 60 + clock[2];
};

const darwinChildrenOf = (pid) => {
  assert(PID_RE.test(pid), `the children of ${JSON.stringify(pid)} were asked for; darwin names a process by a decimal pid`);
  const kids = psRows().filter((row) => row.ppid === pid).map((row) => row.pid);
  assert(kids.every((kid) => kid !== pid), `ps reported pid ${pid} among its own children; a process cannot parent itself`);
  return kids;
};

const darwinUp = (pid) => {
  const found = psRows().find((row) => row.pid === pid);
  if (!found) return UNKNOWN;
  const seconds = elapsedSeconds(found.elapsed);
  assert(Number.isFinite(seconds) && seconds >= 0, `pid ${pid} decoded to an uptime of ${seconds}s from etime ${JSON.stringify(found.elapsed)}; an uptime is a non-negative number of seconds`);
  const shown = `${seconds}s`;
  assert(shown.length > 0 && !/\s/.test(shown), `pid ${pid} reports its uptime as ${JSON.stringify(shown)}; the tree line prints it as the single token after "up ", so it is neither empty nor split by a space`);
  return shown;
};

const darwinArgvOf = (pid, limit) => {
  assert(PID_RE.test(pid), `the dump looked for pid ${JSON.stringify(pid)} in the ps table, and darwin names a process by a decimal pid`);
  const found = psRows().find((row) => row.pid === pid);
  const shown = argvShown(pid, found ? found.argv : "", limit);
  assert(found || shown === UNKNOWN, `pid ${pid} has no ps row, so the dump rendered ${JSON.stringify(shown)} for its command line; a missing row must read as "${UNKNOWN}" beside "up", not as an empty field in the tree line`);
  return shown;
};

const darwinBootSeconds = () => {
  const boot = BOOT_SENTINEL;
  assert(typeof boot === "number" && Number.isFinite(boot), `the tree walk hands ${JSON.stringify(boot)} to the uptime readers as the boot instant; darwin keeps no boot clock, so it answers one finite number rather than NaN, text or nothing`);
  assert(boot === BOOT_SENTINEL, `darwin answers ${JSON.stringify(boot)} for the boot instant; etime already carries each process's own age, so a boot instant computed here would be a second answer disagreeing with the one printed beside it`);
  return boot;
};

module.exports = { bootSeconds: darwinBootSeconds, childrenOf: darwinChildrenOf, up: darwinUp, argvOf: darwinArgvOf, elapsedSeconds, parseRows };