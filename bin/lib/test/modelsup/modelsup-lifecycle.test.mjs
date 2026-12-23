/**
 * Seam: bin/modelsup.sh (bin/lib/modelsuplib) — the child's own lifecycle.
 * A signalled supervisor forwards the signal and exits 143, a server that
 * ignores TERM is killed after the grace, and the server's output is capped.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { accessSync, constants, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import net from "node:net";

import { dispose, fixture, harness, pidOf, probeStub, read, run, spawnWrapper, startStub, waitFor, withFixture, writeScript } from "./helpers.mjs";

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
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
      } catch {
        assert.equal(alive(job), false, `the job pid ${job} refused the signal and is still running, so the test leaks it`);
      }
    }
  });
});

const stateSaveFailureFixture = (h) => {
  const portFile = join(h.work, "port");
  const pidFile = join(h.work, "server-pid");
  const server = join(h.work, "server.js");
  writeFileSync(
    server,
    [
      'const http = require("node:http");',
      'const fs = require("node:fs");',
      "const [, , portPath, pidPath] = process.argv;",
      'fs.writeFileSync(pidPath, String(process.pid));',
      'const server = http.createServer((req, res) => res.end("ok"));',
      'server.listen(0, "127.0.0.1", () => fs.writeFileSync(portPath, String(server.address().port)));',
    ].join("\n"),
  );
  const mvReal = process.env.PATH.split(":")
    .map((entry) => join(entry, "mv"))
    .find((candidate) => {
      try {
        accessSync(candidate, constants.X_OK);
        return true;
      } catch {
        return false;
      }
    });
  assert.ok(mvReal, "an mv to delegate to exists on this host");
  mkdirSync(join(h.work, "bin"));
  writeScript(
    join(h.work, "bin", "mv"),
    `case "$1" in
  ${h.env.MODESUP_STATE_FILE}.tmp.*) printf 'modelsup-test: injected state-save mv failure\\n' >&2; exit 1 ;;
esac
exec ${mvReal} "$@"`,
  );
  writeScript(
    join(h.work, "probe"),
    `[ -f ${portFile} ] && exit 0
[ -f ${h.work}/started ] && exit 1
exit 2`,
  );
  return {
    portFile,
    pidFile,
    env: {
      ...h.env,
      PATH: `${join(h.work, "bin")}:${process.env.PATH}`,
      MODESUP_PROBE_CMD: `sh ${join(h.work, "probe")}`,
      MODESUP_START_CMD: startStub(h.work, `exec node ${server} ${portFile} ${pidFile}`),
      MODESUP_KILL_GRACE_S: "2",
      MODESUP_MAX_LOOPS: "0",
    },
  };
};

const portRefused = (port) =>
  new Promise((resolve) => {
    const socket = net.connect(port, "127.0.0.1");
    socket.setTimeout(2000);
    socket.on("connect", () => {
      socket.destroy();
      resolve(false);
    });
    socket.on("error", () => resolve(true));
    socket.on("timeout", () => {
      socket.destroy();
      resolve(false);
    });
  });

test("a state-save failure after the child starts reaps the child and keeps the failure", async () => {
  await withFixture(async (dir, h) => {
    const { pidFile, portFile, env } = stateSaveFailureFixture(h);
    const child = spawnWrapper(env);
    let stderr = "";
    child.stderr.on("data", (chunk) => (stderr += chunk));
    let serverPid = 0;
    try {
      const exited = new Promise((resolve) => child.on("close", resolve));
      const pid = await waitFor(() => read(pidFile));
      assert.ok(pid, "the server was spawned");
      serverPid = Number(pid.trim());
      const code = await exited;
      assert.match(stderr, /injected state-save mv failure/, "the state-save failure is reported");
      assert.equal(code, 1, "the supervisor keeps the original failure status");
      assert.equal(await waitFor(() => (alive(serverPid) ? null : "gone")), "gone", "the server is reaped, not orphaned");
      const port = Number(read(portFile).trim());
      assert.ok(port > 0, "the server recorded its port");
      assert.ok(await portRefused(port), "the port is released with the server");
    } finally {
      if (serverPid) {
        try {
          process.kill(serverPid, "SIGKILL");
        } catch {}
        await waitFor(() => (alive(serverPid) ? null : "gone"));
      }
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
