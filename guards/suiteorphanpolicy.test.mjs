import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { spawnBackstopMs } from "../harness/lib/spawnbackstop.mjs";

const SUPERVISOR = resolve(import.meta.dirname, "..", "scripts", "suite-supervisor.py");

const nodeRunner = (script) => [process.execPath, "-e",
  `const s = require("child_process").spawnSync("sh", ["-c", ${JSON.stringify(script)}], { stdio: "inherit" });
   process.exit(s.status === null ? 0 : s.status);`];

const pollWhile = (cond, tries, step = 0.02) => `i=0; while [ "$i" -lt ${tries} ] && ${cond}; do sleep ${step}; i=$((i + 1)); done`;

const OWNER_RE = "test=/clone/guards/daemonish\\.test\\.mjs by=window";

const windowOrphanRun = (base, max) => {
  const stamp = join(base, `orphan-${max}.pid`);
  const env = { ...process.env, SUITE_ORPHAN_BASELINE: "" };
  delete env.SUITE_TEST_FILE;
  const list = join(base, `window-${max}.txt`);
  writeFileSync(list, `*anonymous* max=${max}\n`);
  const pidWritten = pollWhile(`[ ! -s "${stamp}" ]`, 250);
  const orphanPending = `{ [ ! -s "$1" ] || kill -0 "$(cat "$1")" 2>/dev/null; }`;
  const ownerWindow = `env SUITE_TEST_FILE=/clone/guards/daemonish.test.mjs sh -c '${pollWhile(orphanPending, 250)}' sh ${JSON.stringify(stamp)} & window=$!`;
  const cmd = [ownerWindow, `( env -i sleep 5 & echo $! > "${stamp}" )`, pidWritten, "wait $window", "exit 0"].join("; ");
  const r = spawnSync("python3", [SUPERVISOR, ...nodeRunner(cmd)], { encoding: "utf8", timeout: spawnBackstopMs(), env: { ...env, SUITE_ORPHAN_BASELINE: list } });
  return { r, stamp };
};

const killRecorded = (stamp) => {
  const orphan = Number(readFileSync(stamp, "utf8").trim());
  if (!Number.isInteger(orphan) || orphan <= 0) return;
  try {
    process.kill(orphan, "SIGKILL");
  } catch (error) {
    assert.equal(error.code, "ESRCH", `killing the recorded orphan ${orphan} failed for a reason other than it being already gone, and this cleanup swallows it — a live process the sweep could not signal is left running against the host`);
  }
};

test("#2198: a by=window orphan counts against the anonymous ceiling instead of failing the run as the named test's owned leak", () => {
  const base = mkdtempSync(join(tmpdir(), "supervisor-window-"));
  try {
    const within = windowOrphanRun(base, 1);
    assert.equal(within.r.status, 0, within.r.stderr);
    assert.match(within.r.stderr, new RegExp(`KNOWN-ORPHAN.*${OWNER_RE}`), within.r.stderr);
    assert.match(within.r.stderr, /1 unattributed orphans, ceiling 1/, within.r.stderr);
    const over = windowOrphanRun(base, 0);
    assert.equal(over.r.status, 6, over.r.stderr);
    assert.match(over.r.stderr, new RegExp(`ORPHAN pid=\\d+ .*${OWNER_RE}`), over.r.stderr);
    assert.doesNotMatch(over.r.stderr, /KNOWN-ORPHAN/, over.r.stderr);
    killRecorded(over.stamp);
    killRecorded(within.stamp);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
