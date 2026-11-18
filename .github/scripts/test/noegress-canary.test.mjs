/**
 * Seam: .github/scripts/test/noegress-canary.test.mjs — the docker rung's canary (#614): it reuses the
 * suites' exact wrap under its own container name, it is bounded and its failure carries
 * the probe's diagnostic in the cannot-run-here vocabulary, and the exec path runs it
 * before wrapping the gate.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { CANARY_STEP, canaryArgv, canaryRefusalLine, runCanary, wrapArgv } from "../../../.github/scripts/egress-deny.mjs";

const DOCKER_PLAN = {
  mode: "docker",
  mechanism: "docker",
  image: "sandcastle:run-pi-in-colima-afk",
  workdir: "/home/agent/workspace",
  containerName: "sandcastle-egress-1-ab",
  probe: {},
};

test("#614 the docker rung's canary reuses the suites' exact wrap — same env flags, mounts, workdir, entrypoint and image — under its own container name", () => {
  const suiteArgv = canaryArgv(DOCKER_PLAN, { HOME: "/tmp", TMPDIR: "/tmp", RPI_EGRESS_DENIED_NS: "docker" }, "node");
  assert.ok(suiteArgv, "docker mode yields a canary argv");
  assert.deepEqual(suiteArgv.slice(0, 5), ["docker", "run", "--rm", "--network", "none"]);
  assert.equal(suiteArgv[5], "--user");
  assert.match(suiteArgv[6], /^\d+:\d+$/, "the container runs under the caller's uid:gid");
  assert.equal(suiteArgv[8], "sandcastle-egress-1-ab-canary", "the canary names its own container under the reaper's prefix");
  assert.ok(suiteArgv.includes("HOME=/tmp"), "the same env flags the suites get");
  assert.ok(suiteArgv.includes("TMPDIR=/tmp"));
  assert.ok(suiteArgv.includes("RPI_EGRESS_DENIED_NS=docker"));
  assert.ok(suiteArgv.includes("-v"), "the tree is mounted like a suite run");
  const n = suiteArgv.length;
  const script = suiteArgv[n - 3];
  assert.deepEqual(suiteArgv.slice(n - 10, n - 3), ["-w", "/home/agent/workspace", "--entrypoint", "/usr/bin/env", "sandcastle:run-pi-in-colima-afk", "bash", "-c"]);
  assert.deepEqual(suiteArgv.slice(n - 2), ["canary", "node"], "the runner rides the canary script's argument");
  for (const probe of ["mktemp -d", "locale", "git rev-parse", "--version"]) {
    assert.ok(script.includes(probe), `the canary probes ${probe}`);
  }
  assert.ok(script.includes("afk-canary.XXXXXX"), "the temp probe creates and removes its own scratch dir");
  assert.match(script, /bounded \d+ mktemp/, "every probe sits under its own deadline");
  assert.equal(canaryArgv({ ...DOCKER_PLAN, mode: "unshare" }, {}, "node"), null, "unshare runs on the host — no canary");
  assert.equal(canaryArgv({ ...DOCKER_PLAN, mode: "marker" }, {}, "node"), null, "inside an outer wrap — no canary");
});

test("#614 the canary is bounded and its failure carries the probe's diagnostic; a pass returns nothing", () => {
  const calls = [];
  const deps = {
    spawnSync: (cmd, args, opts) => {
      calls.push({ cmd, args, opts });
      if (calls.length === 1) return { status: 0 };
      return { status: 3, stderr: "tmp: mktemp -d under TMPDIR=/var/folders/xx/T failed (rc=1) - the container temp root cannot hold a suite's fixtures\n" };
    },
  };
  assert.equal(runCanary(DOCKER_PLAN, {}, "node", deps), null, "a passing canary says nothing");
  assert.equal(calls[0].opts.timeout, 60000, "the canary spawn is bounded");
  assert.match(calls[0].args.at(-3), /1:-node/, "the runner rides the canary script's argument");
  assert.equal(runCanary(DOCKER_PLAN, {}, "node", deps), "tmp: mktemp -d under TMPDIR=/var/folders/xx/T failed (rc=1) - the container temp root cannot hold a suite's fixtures");
  const silent = { spawnSync: () => ({ status: 1, stderr: "" }) };
  assert.match(runCanary(DOCKER_PLAN, {}, "node", silent), /exited 1 without a diagnostic/);
  const killed = { spawnSync: () => ({ status: null, error: { code: "ETIMEDOUT" }, stderr: "" }) };
  assert.match(runCanary(DOCKER_PLAN, {}, "node", killed), /killed at the 60s bound/);
  assert.equal(runCanary({ ...DOCKER_PLAN, mode: "none" }, {}, "node", { spawnSync: () => ({ status: 1 }) }), null, "no container — no canary");
  assert.equal(calls.length, 2, "the none-mode host never spawns a canary");
});

test("#614 a canary failure speaks the existing cannot-run-here vocabulary, naming the canary step, the container repair and the probe's diagnostic on one line", () => {
  const line = canaryRefusalLine("tmp: mktemp -d under TMPDIR=/var/folders/xx/T failed (rc=1)\nsecond line");
  assert.match(line, /^FAIL canary — the step cannot run here: install a container environment that can run the suites \(rebuild the image: bin\/afk\.sh\) — tmp: mktemp -d under TMPDIR=\/var\/folders\/xx\/T failed \(rc=1\) second line$/);
  assert.match(line, /^FAIL canary — the step cannot run here: install /, "hostToolGap() routes this line without a second parser");
  assert.equal(CANARY_STEP, "canary");
  assert.match(canaryRefusalLine(""), /the container produced no diagnostic$/);
});

test("#614 the exec path runs the canary before wrapping the gate — a broken container refuses the whole-tree run with the cannot-run-here vocabulary", () => {
  const src = readFileSync(".github/scripts/egresslib/exec.mjs", "utf8");
  const start = src.indexOf("function execMain");
  const end = src.indexOf("function planMain");
  assert.ok(start !== -1 && end > start, "execMain is where the pin looks");
  const body = src.slice(start, end);
  const stopAt = body.indexOf("execCanaryStop(plan, argv, deps)");
  const wrapAt = body.indexOf("wrapArgv(argv");
  assert.ok(stopAt !== -1, "the exec wrap consults the canary");
  assert.ok(wrapAt !== -1 && stopAt < wrapAt, "the canary precedes the wrapped command");
  const stopStart = src.indexOf("function execCanaryStop");
  const stopBody = src.slice(stopStart, src.indexOf("function execMain"));
  assert.ok(stopBody.indexOf("runCanary(plan") !== -1, "the stop helper runs the canary");
  assert.match(stopBody, /process\.exit\(3\)/, "a canary refusal exits cannot-run-here, not as a gate failure");
  assert.match(stopBody, /canaryCleanup\(plan, deps\)/, "a refused run still reaps its canary container");
  const cleanupSrc = readFileSync(".github/scripts/egresslib/canary.mjs", "utf8");
  const cleanupBody = cleanupSrc.slice(cleanupSrc.indexOf("export function canaryCleanup"));
  assert.match(cleanupBody, /"docker", "rm", "-f"/, "the cleanup reaps the canary container by name");
});
