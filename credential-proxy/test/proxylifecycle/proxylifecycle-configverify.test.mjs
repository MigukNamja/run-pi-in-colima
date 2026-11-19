import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { startProxyLifecycle } from "../../src/proxylifecycle/proxylifecycle.mjs";
import { fakeDockerFor, lifeFixture, tarOfWithPax } from "./proxylifecycle-lifecycle-cases.mjs";

test("verifyCopiedConfig: a pax-extended archive (GNU tar) still yields the exact config bytes", async () => {
  const f = lifeFixture();
  try {
    const docker = fakeDockerFor(f.cfgText, { cpOut: tarOfWithPax(f.cfgText) });
    const life = await startProxyLifecycle({ storeDir: f.storeDir, docker, noSignalHandlers: true });
    assert.match(life.container, /^rpi-proxy-/, "a pax-extended archive verifies clean and the run proceeds");
    await life.teardown();
  } finally {
    f.dispose();
  }
});

test("verifyCopiedConfig: the cp-out verification happens after cp and before start", async () => {
  const f = lifeFixture();
  try {
    const docker = fakeDockerFor(f.cfgText);
    const life = await startProxyLifecycle({ storeDir: f.storeDir, docker, noSignalHandlers: true });
    const idx = (pred) => docker.calls.findIndex(pred);
    const cpIn = idx((c) => c[0] === "cp" && c[1].endsWith(".cfg") && !c[1].startsWith("rpi-proxy-"));
    const cpOut = idx((c) => c[0] === "cp" && c[c.length - 1] === "-");
    const start = idx((c) => c[0] === "start");
    assert.ok(cpIn >= 0 && cpOut > cpIn && start > cpOut, `ordering must be cp-in (${cpIn}) → cp-out verify (${cpOut}) → start (${start})`);
    await life.teardown();
  } finally {
    f.dispose();
  }
});

test("verifyCopiedConfig: a sha-mismatching copy names the container and the byte count", async () => {
  const f = lifeFixture();
  try {
    const docker = fakeDockerFor(f.cfgText, { cpOut: tarOfWithPax(f.cfgText + "\n# rogue line\n") });
    await assert.rejects(
      () => startProxyLifecycle({ storeDir: f.storeDir, docker, noSignalHandlers: true }),
      /config copy verification failed[\s\S]*usr\/local\/etc\/haproxy\/haproxy\.cfg: \d+ bytes/,
    );
  } finally {
    f.dispose();
  }
});

test("verifyCopiedConfig: a 0644 copy (other-readable, non-writable) passes the mode gate", async () => {
  const f = lifeFixture();
  try {
    const docker = fakeDockerFor(f.cfgText);
    const life = await startProxyLifecycle({ storeDir: f.storeDir, docker, noSignalHandlers: true });
    assert.match(life.container, /^rpi-proxy-/, "an other-readable copy passes the mode gate and the run proceeds to start");
    await life.teardown();
  } finally {
    f.dispose();
  }
});
