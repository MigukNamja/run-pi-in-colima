/**
 * Seam: bin/modelsup.sh (bin/lib/modelsuplib) — the child's own lifecycle.
 * A signalled supervisor forwards the signal and exits 143, a server that
 * ignores TERM is killed after the grace, and the server's output is capped.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { dispose, fixture, harness, pidOf, probeStub, read, run, spawnWrapper, startStub, waitFor, writeScript } from "./helpers.mjs";

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const withFixture = async (fn) => {
  const dir = fixture();
  try {
    return await fn(dir, harness(dir));
  } finally {
    dispose(dir);
  }
};

test("a signalled supervisor forwards the signal and exits 143", async () => {
  await withFixture(async (dir, h) => {
    const marker = `${h.work}/term-received`;
    const env = {
      ...h.env,
      MODESUP_PROBE_CMD: probeStub(h.work, ["2", "1"]),
      MODESUP_START_CMD: startStub(
        h.work,
        `sleep 300 & job=$!; trap 'kill $job 2>/dev/null; echo TERMED >> ${marker}; exit 0' TERM; wait`,
      ),
      MODESUP_MAX_LOOPS: "0",
    };
    const child = spawnWrapper(env);
    const started = await waitFor(() => read(`${h.work}/started`));
    assert.ok(started, "the server was spawned");
    child.kill("SIGTERM");
    const code = await new Promise((resolve) => child.on("exit", resolve));
    assert.equal(code, 143, "the supervisor exits on the signal it was given");
    assert.equal(await waitFor(() => (read(marker) ? "TERMED" : null)), "TERMED", "the server was told to stop, not orphaned");
  });
});

test("a server that ignores TERM is killed after the grace", async () => {
  await withFixture(async (dir, h) => {
    const env = {
      ...h.env,
      MODESUP_PROBE_CMD: probeStub(h.work, ["2", "1"]),
      MODESUP_START_CMD: startStub(h.work, `trap '' TERM; sleep 300 & echo $! >> ${h.work}/job; wait`),
      MODESUP_KILL_GRACE_S: "2",
      MODESUP_MAX_LOOPS: "0",
    };
    const child = spawnWrapper(env);
    assert.ok(await waitFor(() => read(`${h.work}/started`)), "the server was spawned");
    const server = pidOf(h.work);
    child.kill("SIGTERM");
    const code = await new Promise((resolve) => child.on("exit", resolve));
    assert.equal(code, 143);
    assert.equal(await waitFor(() => (alive(server) ? null : "gone")), "gone", "a server that will not die is killed");
    const job = Number(read(`${h.work}/job`).trim());
    if (job) {
      try {
        process.kill(job);
      } catch {}
    }
  });
});

test("the server's output is capped and the cap is announced", async () => {
  await withFixture(async (dir, h) => {
    const done = `${h.work}/server-done`;
    writeScript(
      `${h.work}/probe`,
      `n=$(cat ${h.work}/probe-count)
n=$((n + 1))
echo "$n" > ${h.work}/probe-count
[ "$n" -eq 1 ] && exit 2
until [ -f "${done}" ]; do sleep 0.05; done
exit 0`,
    );
    const env = {
      ...h.env,
      MODESUP_PROBE_CMD: `sh ${h.work}/probe`,
      MODESUP_START_CMD: startStub(h.work, `i=0; while [ $i -lt 200 ]; do printf 'x%.0s' 1 2 3 4 5 6 7 8 9 0 1 2 3 4 5 6 7 8 9 0; i=$((i+1)); done; touch ${done}; exit 0`),
      MODESUP_OUTPUT_MAX_BYTES: "1000",
      MODESUP_MAX_LOOPS: "2",
    };
    const r = run(env);
    assert.equal(r.status, 0, r.stderr);
    const log = read(`${h.work}/log`);
    assert.ok(log.length <= 1200, `the log stayed near the cap: ${log.length} bytes`);
    assert.match(log, /output truncated to its last 1000 bytes/);
  });
});
