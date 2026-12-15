import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { evidenceFor, streamWatch, watchdogArtifactPath, writeWatchdogArtifact } from "../../src/watchdogevidence.mjs";
import { appendWatchdogNote } from "../../src/watchdogreport.mjs";
import { watchdogSnapshot } from "./watchdogfixture.mjs";

test("#700: the artifact lands under .sandcastle/logs and the outbox note is appended, not replaced", () => {
  const root = mkdtempSync(join(tmpdir(), "watchdog-capture-"));
  try {
    const outbox = join(root, ".sandcastle", "outbox");
    const watch = streamWatch({ now: () => 1 });
    watch.startedAt = 0;
    watch.iterationStartedAt = 0;
    watch.lastStreamAt = 0;
    watch.closedAt = 600_000;
    watch.snapshot = watchdogSnapshot();
    const evidence = evidenceFor({ watch, rejected: new Error("Agent idle for 600 seconds"), ticket: 700 });
    const rel = writeWatchdogArtifact({ root, evidence });
    evidence.artifact = rel;
    assert.equal(rel, watchdogArtifactPath({ evidence, root }).slice(root.length + 1));
    const record = JSON.parse(readFileSync(join(root, rel), "utf8"));
    assert.equal(record.idleSecs, 600);
    assert.equal(record.processTree.agentFound, true);

    mkdirSync(outbox, { recursive: true });
    writeFileSync(join(outbox, "700.md"), "# session note\n");
    appendWatchdogNote({ outboxDir: outbox, evidence, artifactRel: rel });
    const note = readFileSync(join(outbox, "700.md"), "utf8");
    assert.match(note, /^# session note/);
    assert.match(note, /Watchdog capture/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
