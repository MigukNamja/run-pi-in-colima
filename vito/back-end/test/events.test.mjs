import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventTailer, lastEventFrames, parseEventFrame, parseEventLines, sseFrame, sseHeartbeat, sseStatus } from "../src/events.mjs";

function tempFile(lines, { tornTail = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "steward-events-"));
  const file = join(dir, "events.ndjson");
  writeFileSync(file, lines.map((line) => `${JSON.stringify({ seq: line.seq ?? 1, line: line.line ?? "x" })}\n`).join(""));
  if (tornTail) writeFileSync(file, `{"seq":9,"line":"torn`);
  return file;
}

test("parseEventFrame demands a usable seq", () => {
  assert.deepEqual(parseEventFrame(`{"seq":3,"line":"hi"}`, "f"), { seq: 3, raw: `{"seq":3,"line":"hi"}` });
  assert.throws(() => parseEventFrame(`{"line":"hi"}`, "some/file"), /some\/file.*usable seq/);
  assert.throws(() => parseEventFrame(`{oops`, "some/file"), /some\/file.*corrupt complete event line/);
});

test("parseEventLines skips blank lines and keeps order", () => {
  const frames = parseEventLines(`{"seq":1,"line":"a"}\n\n{"seq":2,"line":"b"}\n`, "f");
  assert.deepEqual(frames.map((f) => f.seq), [1, 2]);
});

test("lastEventFrames replays the last 2000 complete lines and never a torn tail", () => {
  const file = tempFile(Array.from({ length: 2500 }, (_, i) => ({ seq: i + 1, line: `l${i + 1}` })));
  const frames = lastEventFrames(file);
  assert.equal(frames.length, 2000);
  assert.equal(frames[0].seq, 501);
  assert.equal(frames[1999].seq, 2500);
  const torn = tempFile([], { tornTail: true });
  assert.deepEqual(lastEventFrames(torn), []);
  assert.deepEqual(lastEventFrames(join(tmpdir(), "no-such-dir", "events.ndjson")), []);
});

test("lastEventFrames caps replay by bytes and drops the partial head", () => {
  const dir = mkdtempSync(join(tmpdir(), "steward-events-"));
  const file = join(dir, "events.ndjson");
  const lines = [];
  for (let i = 1; i <= 50; i++) lines.push(`{"seq":${i},"line":"${"x".repeat(200)}"}\n`);
  writeFileSync(file, lines.join(""));
  const frames = lastEventFrames(file, { maxLines: 2000, maxBytes: 1000 });
  assert.ok(frames.length < 50);
  assert.deepEqual(frames.map((f) => f.seq), Array.from({ length: frames.length }, (_, i) => 50 - frames.length + 1 + i));
});

test("EventTailer polls complete lines only and advances its offset", () => {
  const dir = mkdtempSync(join(tmpdir(), "steward-tail-"));
  const file = join(dir, "events.ndjson");
  const tailer = new EventTailer(file);
  assert.equal(tailer.offset, 0);
  assert.deepEqual(tailer.poll().map((f) => f.seq), []);
  appendFileSync(file, `{"seq":1,"line":"a"}\n{"seq":2,"line":"b"}`);
  assert.deepEqual(tailer.poll().map((f) => f.seq), [1]);
  assert.deepEqual(tailer.poll().map((f) => f.seq), []);
  writeFileSync(file, `{"seq":1,"line":"a"}\n{"seq":2,"line":"b"}\n{"seq":3,"line":"c"}\n`);
  assert.deepEqual(tailer.poll().map((f) => f.seq), [2, 3]);
  appendFileSync(file, `{"seq":4,"line":"d"}\n`);
  assert.deepEqual(tailer.poll().map((f) => f.seq), [4]);
  writeFileSync(file, `{"seq":1,"line":"reset"}\n`);
  assert.deepEqual(tailer.poll().map((f) => f.seq), [1]);
});

test("EventTailer starts at a requested offset for resume", () => {
  const dir = mkdtempSync(join(tmpdir(), "steward-tail-"));
  const file = join(dir, "events.ndjson");
  const text = `{"seq":1,"line":"a"}\n{"seq":2,"line":"b"}\n`;
  writeFileSync(file, text);
  const tailer = new EventTailer(file, { startOffset: Buffer.byteLength(`{"seq":1,"line":"a"}\n`) });
  assert.deepEqual(tailer.poll().map((f) => f.seq), [2]);
});

test("sse encoding helpers produce spec-shaped frames", () => {
  assert.equal(sseFrame({ seq: 7, raw: `{"seq":7,"line":"x"}` }), `id: 7\ndata: {"seq":7,"line":"x"}\n\n`);
  assert.equal(sseStatus("cancelled"), `event: status\ndata: {"status":"cancelled"}\n\n`);
  assert.equal(sseHeartbeat(), ": ping\n\n");
});
