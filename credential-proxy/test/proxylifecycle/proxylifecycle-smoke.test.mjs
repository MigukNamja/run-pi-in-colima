import { test } from "node:test";
import assert from "node:assert/strict";
import { proxySmoke } from "../../src/proxylifecycle/proxylifecycle.mjs";
import { certStub, fakeDockerFor, lifeFixture } from "./proxylifecycle-lifecycle-cases.mjs";

test("proxySmoke: all-green — 2xx probes, cert attached, teardown still runs", async () => {
  const f = lifeFixture();
  try {
    const docker = fakeDockerFor(f.cfgText, { probe: "HTTP/1.1 200 OK\ncontent here\n" });
    const r = await proxySmoke({ storeDir: f.storeDir, docker, validateFn: certStub(), noSignalHandlers: true });
    assert.equal(r.ok, true);
    assert.equal(r.degraded, false);
    assert.deepEqual(r.probes.map((p) => p.code), [200]);
    assert.equal(r.probes[0].provider, "greenpt");
    assert.equal(r.probes[0].url, "http://llmproxy:8081/v1/models");
    assert.ok(r.probes[0].ok);
    assert.deepEqual(r.cert, { tool: "docker", version: "3.4.7-fake" });
    assert.equal(r.sidecarState, undefined, "an all-green run has no sidecar diagnostics");
    assert.ok(docker.calls.some((c) => c[0] === "rm"), "the smoke run tears its sidecar down");
    assert.ok(docker.calls.some((c) => c[0] === "run" && c.includes("--rm") && c.join(" ").includes("wget")), "the probes are one-off wget containers on the run network");
  } finally {
    f.dispose();
  }
});

test("proxySmoke: a 404 is a plain FAIL — not degraded, diagnostics captured", async () => {
  const f = lifeFixture();
  try {
    const docker = fakeDockerFor(f.cfgText, { probe: "HTTP/1.1 404 Not Found\n" });
    const r = await proxySmoke({ storeDir: f.storeDir, docker, validateFn: certStub(), noSignalHandlers: true });
    assert.equal(r.ok, false);
    assert.equal(r.degraded, false, "404 is a route/config problem, not a degraded upstream");
    assert.equal(r.probes[0].code, 404);
    assert.equal(r.sidecarState, "exited exit=1 oom=false err=");
    assert.ok(typeof r.sidecarLogs === "string", "a failed run captures the sidecar logs");
    assert.ok(docker.calls.some((c) => c[0] === "rm"), "the failing run still tears down");
  } finally {
    f.dispose();
  }
});

test("proxySmoke: a 5xx is DEGRADED — listener up, upstream broken", async () => {
  const f = lifeFixture();
  try {
    const docker = fakeDockerFor(f.cfgText, { probe: "HTTP/1.1 503 Service Unavailable\n" });
    const r = await proxySmoke({ storeDir: f.storeDir, docker, validateFn: certStub(), noSignalHandlers: true });
    assert.equal(r.ok, false);
    assert.equal(r.degraded, true, "5xx means the listener answered but the upstream path is broken");
    assert.equal(r.probes[0].code, 503);
  } finally {
    f.dispose();
  }
});

test("proxySmoke: --keep skips teardown so the operator can inspect the sidecar", async () => {
  const f = lifeFixture();
  try {
    const docker = fakeDockerFor(f.cfgText);
    const r = await proxySmoke({ storeDir: f.storeDir, docker, validateFn: certStub(), noSignalHandlers: true, keep: true });
    assert.equal(r.ok, true);
    assert.ok(!docker.calls.some((c) => c[0] === "rm"), "--keep must skip the teardown");
  } finally {
    f.dispose();
  }
});

test("proxySmoke: a certifier refusal surfaces before any container runs", async () => {
  const f = lifeFixture();
  try {
    const docker = fakeDockerFor(f.cfgText);
    await assert.rejects(
      () => proxySmoke({ storeDir: f.storeDir, docker, validateFn: () => { throw new Error("config rejected by certifier"); }, noSignalHandlers: true }),
      /config rejected by certifier/,
    );
    assert.ok(!docker.calls.some((c) => c[0] === "network" && c[1] === "create"), "no network is created when the certifier refuses");
  } finally {
    f.dispose();
  }
});
