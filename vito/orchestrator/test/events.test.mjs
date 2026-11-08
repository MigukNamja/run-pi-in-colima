import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventLog, readEvents } from "../src/events.mjs";

function tempDir() {
  return mkdtempSync(join(tmpdir(), "vito-events-"));
}

test("append assigns a monotonic seq and stores the raw line verbatim", () => {
  const file = join(tempDir(), "events.ndjson");
  const log = EventLog.open(file);
  assert.equal(log.append(`{"type":"agent_start"}`), 1);
  assert.equal(log.append(`{"type":"tool_execution_start","toolName":"read"}`), 2);
  assert.equal(log.append(`{"type":"agent_settled","usage":{"cost":0.01}}`), 3);
  const events = readEvents(file);
  assert.deepEqual(
    events.map((e) => e.seq),
    [1, 2, 3],
  );
  assert.equal(events[1].line, `{"type":"tool_execution_start","toolName":"read"}`);
});

test("a torn final line is truncated on open and the next append continues cleanly", () => {
  const file = join(tempDir(), "events.ndjson");
  writeFileSync(file, `{"seq":1,"line":"a"}\n{"seq":2,"line":"b"}\n{"seq":3,"lin`);
  assert.deepEqual(
    readEvents(file).map((e) => e.seq),
    [1, 2],
  );
  const log = EventLog.open(file);
  assert.equal(log.lastSeq, 2);
  assert.equal(readFileSync(file, "utf8"), `{"seq":1,"line":"a"}\n{"seq":2,"line":"b"}\n`);
  assert.equal(log.append(`{"type":"agent_start"}`), 3);
  const raw = readFileSync(file, "utf8");
  assert.ok(!raw.includes(`{"seq":3,"lin\n`), "no torn fragment may survive as a complete line");
  assert.deepEqual(
    readEvents(file).map((e) => e.seq),
    [1, 2, 3],
  );
});

test("a torn-only file reads as empty and the first append still starts at 1", () => {
  const file = join(tempDir(), "events.ndjson");
  writeFileSync(file, `{"seq":1,"lin`);
  const log = EventLog.open(file);
  assert.deepEqual(readEvents(file), []);
  assert.equal(log.append("x"), 1);
  assert.deepEqual(
    readEvents(file).map((e) => e.seq),
    [1],
  );
});

test("seq survives a reopen — monotonic across processes", () => {
  const dir = tempDir();
  const file = join(dir, "events.ndjson");
  const first = EventLog.open(file);
  first.append("one");
  first.append("two");
  const second = EventLog.open(file);
  assert.equal(second.lastSeq, 2);
  assert.equal(second.append("three"), 3);
  assert.deepEqual(
    readEvents(file).map((e) => e.seq),
    [1, 2, 3],
  );
});

test("blank lines are skipped and never consume a seq", () => {
  const file = join(tempDir(), "events.ndjson");
  const log = EventLog.open(file);
  assert.equal(log.append(""), null);
  assert.equal(log.append("   "), null);
  assert.equal(log.append("x"), 1);
  assert.deepEqual(
    readEvents(file).map((e) => e.seq),
    [1],
  );
});

test("a corrupt complete line fails loud, not silent", () => {
  const file = join(tempDir(), "events.ndjson");
  writeFileSync(file, `{"seq":1,"line":"ok"}\nnot json at all\n`);
  assert.throws(() => readEvents(file), /corrupt complete event line/);
  assert.equal(existsSync(file), true);
});
