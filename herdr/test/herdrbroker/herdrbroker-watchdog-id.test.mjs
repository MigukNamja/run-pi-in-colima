import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { sleep, waitFor, startHerdrbrokerFixture, WD_A, WD_B, WD_EXISTS, fakeInspect, removalFixture } from "./herdrbroker-fixture.mjs";
import { sockDir } from "../../../harness/lib/sockroot.mjs";
const BROKER_SRC = resolve(import.meta.dirname, "..", "..", "src", "herdr-broker", "herdr-broker.mjs");

test("#329 watchdog: the sandbox id file naming a different container stops a confirmed broker (replacement, faster than two strikes)", async () => {
  const dir = sockDir("herdrbroker-");
  try {
    const mod = await import(BROKER_SRC);
    const idPath = removalFixture(dir, WD_A);
    const fake = fakeInspect(() => WD_EXISTS);
    const { broker, logLines, cleanup } = await startHerdrbrokerFixture(mod, {
      containerIdPath: idPath,
      containerRemovalPollMs: 20,
      inspectContainer: fake.fn,
    });
    try {
      assert.ok(await waitFor(() => fake.calls.length >= 1));
      writeFileSync(idPath, `${WD_B}\n`);
      assert.ok(await waitFor(() => !broker.isListening()), "a different id in the file = confirmed replacement → stop");
      assert.ok(fake.calls.every((id) => id === WD_A), "no probe of the new id — the replacement verdict needs none");
      assert.ok(logLines.some((l) => l.includes("confirmed replaced") && l.includes(WD_B)));
    } finally {
      broker.stop();
      cleanup();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#329 watchdog: an unreadable id file keeps probing the captured id", async () => {
  const dir = sockDir("herdrbroker-");
  try {
    const mod = await import(BROKER_SRC);
    const idPath = removalFixture(dir, WD_A);
    const fake = fakeInspect(() => WD_EXISTS);
    const { broker, logLines, cleanup } = await startHerdrbrokerFixture(mod, {
      containerIdPath: idPath,
      containerRemovalPollMs: 20,
      inspectContainer: fake.fn,
    });
    try {
      assert.ok(await waitFor(() => fake.calls.length >= 1));
      rmSync(idPath);
      assert.ok(await waitFor(() => fake.calls.length >= 3), `probing continues on the captured id (got ${fake.calls.length})`);
      assert.equal(broker.isListening(), true);
      assert.ok(fake.calls.every((id) => id === WD_A), "every probe targets the captured id");
      assert.equal(logLines.filter((l) => l.includes("STOPPED")).length, 0);
    } finally {
      broker.stop();
      cleanup();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#329 watchdog: containerRemovalPollMs 0 disables the poll — zero probes with a valid id on file", async () => {
  const dir = sockDir("herdrbroker-");
  try {
    const mod = await import(BROKER_SRC);
    const idPath = removalFixture(dir, WD_A);
    const fake = fakeInspect(() => WD_EXISTS);
    const { broker, cleanup } = await startHerdrbrokerFixture(mod, {
      containerIdPath: idPath,
      containerRemovalPollMs: 0,
      inspectContainer: fake.fn,
    });
    try {
      await sleep(120);
      assert.equal(fake.calls.length, 0, "the disabled watchdog never probes");
      assert.equal(broker.isListening(), true);
    } finally {
      broker.stop();
      cleanup();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
