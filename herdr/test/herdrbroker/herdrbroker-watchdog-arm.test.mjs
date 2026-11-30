import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { sleep, waitFor, startBroker, WD_A, WD_B, WD_C, WD_EXISTS, wdRemoved, fakeInspect, removalFixture } from "./herdrbroker-fixture.mjs";
import { sockDir } from "../../../harness/lib/sockroot.mjs";
const BROKER_SRC = resolve(import.meta.dirname, "..", "..", "src", "herdr-broker", "herdr-broker.mjs");

test("#329 watchdog: no valid container id — missing file, junk file, or no path configured — never arms a probe", async () => {
  const dir = sockDir("herdrbroker-");
  try {
    const mod = await import(BROKER_SRC);
    const fake = fakeInspect(() => WD_EXISTS);
    const { broker, cleanup } = await startBroker(mod, {
      containerIdPath: join(dir, "absent-sandbox-id"),
      containerRemovalPollMs: 20,
      inspectContainer: fake.fn,
    });
    try {
      await sleep(100);
      assert.equal(fake.calls.length, 0, "a missing id file spawns nothing");
      assert.equal(broker.isListening(), true);
      writeFileSync(join(dir, "absent-sandbox-id"), "not-a-container-id\n");
      await sleep(100);
      assert.equal(fake.calls.length, 0, "a junk id file spawns nothing");
    } finally {
      broker.stop();
      cleanup();
    }
    const fake2 = fakeInspect(() => WD_EXISTS);
    const { broker: broker2, logLines: logLines2, cleanup: cleanup2 } = await startBroker(mod, {
      containerRemovalPollMs: 20,
      inspectContainer: fake2.fn,
    });
    try {
      await sleep(100);
      assert.equal(fake2.calls.length, 0, "no containerIdPath configured spawns nothing");
      assert.equal(broker2.isListening(), true);
      assert.ok(logLines2.some((l) => l.includes("WATCHDOG OFF")), "the disarm is loud, never silent (#420)");
    } finally {
      broker2.stop();
      cleanup2();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#329 watchdog: a stale capture re-captures when the id file moves before any confirmation — the current session's own id arriving never stops a fresh broker; after confirmation a change is a replacement", async () => {
  const dir = sockDir("herdrbroker-");
  try {
    const mod = await import(BROKER_SRC);
    const idPath = removalFixture(dir, WD_A);
    const fake = fakeInspect((n, id) => (id === WD_A ? wdRemoved(id) : WD_EXISTS));
    const { broker, logLines, cleanup } = await startBroker(mod, {
      containerIdPath: idPath,
      containerRemovalPollMs: 20,
      inspectContainer: fake.fn,
    });
    try {
      assert.ok(await waitFor(() => fake.calls.length >= 1), "first tick probes the stale id (removed — never confirmed)");
      writeFileSync(idPath, `${WD_B}\n`);
      assert.ok(await waitFor(() => fake.calls.length >= 2), `probing moved on (got ${JSON.stringify(fake.calls)})`);
      assert.equal(broker.isListening(), true, "stale capture + change = re-capture, never a stop");
      assert.equal(fake.calls[0], WD_A);
      assert.ok(fake.calls.slice(1).every((id) => id === WD_B), "probing moved to the current id");
      writeFileSync(idPath, `${WD_C}\n`);
      assert.ok(await waitFor(() => !broker.isListening()), "after confirmation a change is a replacement → stop");
      assert.ok(logLines.some((l) => l.includes("confirmed replaced") && l.includes(WD_C)));
    } finally {
      broker.stop();
      cleanup();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#329 watchdog: the poll timer is unref'd — a bare process holding a started broker with an armed watchdog exits promptly", async () => {
  const dir = sockDir("herdrbroker-");
  try {
    const modPath = BROKER_SRC;
    const script = `
      const m = await import(${JSON.stringify(pathToFileURL(modPath).href)});
      const fs = await import("node:fs");
      const os = await import("node:os");
      const path = await import("node:path");
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wd-unref-"));
      fs.writeFileSync(path.join(dir, "sandbox-id"), "${WD_A}\\n");
      await m.startHerdrBroker({
        socketPath: path.join(dir, "herdr.sock"),
        paneId: "pane-wd",
        containerIdPath: path.join(dir, "sandbox-id"),
        containerRemovalPollMs: 20,
        inspectContainer: async () => ({ code: 0, stderr: "" }),
        log: () => {},
      });
    `;
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (d) => {
      stderr += d.toString();
    });
    const exited = await Promise.race([
      new Promise((res) => child.on("close", (code) => res(code))),
      sleep(2500).then(() => null),
    ]);
    if (exited === null) child.kill("SIGKILL");
    assert.notEqual(exited, null, `a ref'd watchdog interval would hang the launcher process (stderr: ${stderr.slice(0, 400)})`);
    assert.equal(exited, 0, `clean exit (stderr: ${stderr.slice(0, 400)})`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
