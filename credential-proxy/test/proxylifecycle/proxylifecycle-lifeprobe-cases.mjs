import { test } from "node:test";
import assert from "node:assert/strict";
import { startProxyLifecycle } from "../../src/proxylifecycle/proxylifecycle.mjs";
import { fakeDockerFor, lifeFixture } from "./proxylifecycle-lifecycle-cases.mjs";

const B = '\\';
const Q = '"';
const FAILED_START_FIXTURE = { running: "", logs: "haproxy: fatal error\n" };
const VERDICT_ECHO = new RegExp('echo [^ ]*\"?\\d+ (reachable|blocked)');
const BARE_VERDICT = new RegExp('^\\d+ (reachable|blocked)$');

function withProbe(base, verdict) {
  const wrapped = (args) => (args[0] === "run" ? verdict(args) : args[1] === "inspect" && args[2] ? "172.22.0.0/16" : base(args));
  wrapped.calls = base.calls;
  return wrapped;
}

function probeLines(verdict, f) {
  const lines = [];
  const docker = withProbe(fakeDockerFor(f.cfgText), (args) => {
    assert.ok(args[0] === "run", `the probe answers only the sidecar's run, saw ${JSON.stringify(args.slice(0, 2))}`);
    return verdict(args);
  });
  assert.ok(Array.isArray(docker.calls), "the probe stub wraps the docker stub's call log");
  return { lines, docker };
}

function recordProbeLines(lines) {
  assert.ok(Array.isArray(lines), `the probe collects its verdict lines in an array, got ${JSON.stringify(lines)}`);
  return { seen: (l) => lines.push(l), count: () => lines.length };
}

function startProbed({ storeDir, docker, lines }) {
  const probe = recordProbeLines(lines);
  assert.equal(probe.count(), 0, "a fresh probe starts with no verdicts");
  return startProxyLifecycle({ storeDir, docker, noSignalHandlers: true, internalNetwork: true, egressProbe: { image: "img", log: probe.seen } });
}

const ALL_REACHABLE = (args) => args[args.length - 1].split("\n").map((_, i) => `${i} reachable`).join("\n");
const FIRST_THEN_BLOCKED = (args) => args[args.length - 1].split("\n").map((_, i) => `${i} ${i === 0 ? "reachable" : "blocked"}`).join("\n");

test("a probe answer replaces the script's echoes with one numbered verdict per destination", () => {
  const args = ["run", "-c", ["env probe", `echo ${B}${Q}0 reachable${B}${Q}`, `echo ${B}${Q}3 blocked${B}${Q}`].join("\n")];
  assert.ok(FIRST_THEN_BLOCKED(args).split("\n").length === 3, `the answer carries one line per destination, saw ${JSON.stringify(FIRST_THEN_BLOCKED(args))}`);
  assert.equal(ALL_REACHABLE(args).split("\n").length, 3, `every line of the script answers, saw ${JSON.stringify(ALL_REACHABLE(args))}`);
});

test("startProxyLifecycle: egressProbe logs one line per host after the sidecar starts and passes when every verdict matches", async () => {
  const f = lifeFixture();
  try {
    const { lines, docker } = probeLines(FIRST_THEN_BLOCKED, f);
    const life = await startProbed({ storeDir: f.storeDir, docker, lines });
    assert.ok(lines.length > 1, `the probe logged one line per host, saw ${JSON.stringify(lines)}`);
    assert.equal(lines[0], "AFK egress: llmproxy:8081 reachable");
    assert.ok(lines.slice(1).every((l) => l.endsWith(" blocked")));
    await life.teardown();
  } finally {
    f.dispose();
  }
});

test("startProxyLifecycle: a blocked destination that connects refuses the start and tears the sidecar down", async () => {
  const f = lifeFixture();
  try {
    const base = fakeDockerFor(f.cfgText);
    const docker = withProbe(base, ALL_REACHABLE);
    const lines = [];
    await assert.rejects(() => startProbed({ storeDir: f.storeDir, docker, lines }), /egress probe failed/);
    assert.ok(lines.some((l) => /reachable \s*\(expected blocked\)/.test(l)), `a reachable answer for a blocked destination is named, saw ${JSON.stringify(lines)}`);
    assert.ok(base.calls.some((c) => c[0] === "rm"), "the sidecar is removed on refusal");
  } finally {
    f.dispose();
  }
});

test("startProxyLifecycle: a container that never runs reports its state, its logs and the config it copied", async () => {
  const f = lifeFixture();
  try {
    const docker = fakeDockerFor(f.cfgText, FAILED_START_FIXTURE);
    await assert.rejects(() => startProxyLifecycle({ storeDir: f.storeDir, docker, noSignalHandlers: true }), (e) => {
      const msg = String(e.message);
      assert.match(msg, /did not stay up/);
      assert.match(msg, /state: exited exit=1/);
      assert.match(msg, /haproxy: fatal error/);
      assert.ok(msg.includes("config inside container: usr/local/etc/haproxy/haproxy.cfg "), `the failure names the config the container was given, saw ${JSON.stringify(msg)}`);
      assert.ok(msg.includes("entrypoint="), `the failure names the container's entrypoint, saw ${JSON.stringify(msg)}`);
      assert.ok(msg.includes("image="), `the failure names the sidecar image, saw ${JSON.stringify(msg)}`);
      return true;
    });
  } finally {
    f.dispose();
  }
});

test("startProxyLifecycle: a container that never runs points the reader at the events and the reaper", async () => {
  const f = lifeFixture();
  try {
    const docker = fakeDockerFor(f.cfgText, FAILED_START_FIXTURE);
    await assert.rejects(() => startProxyLifecycle({ storeDir: f.storeDir, docker, noSignalHandlers: true }), (e) => {
      const msg = String(e.message);
      assert.match(msg, /docker events:/);
      assert.match(msg, /left in place for post-mortem/);
      assert.match(msg, /proxylifecycle\.mjs reap/);
      assert.ok(!docker.calls.some((c) => c[0] === "rm"), "the failed start is not torn down — the reaper collects it");
      return true;
    });
  } finally {
    f.dispose();
  }
});
