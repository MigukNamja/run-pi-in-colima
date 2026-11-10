import { test } from "node:test";
import assert from "node:assert/strict";
import { acceptKey, closeFrame, createFrameReader, isTerminalStatus, parseRunTopic, pongFrame, runErrorFrame, runEventFrame, runStatusData, textFrame, WsFrameError } from "../src/wsframes.mjs";

function clientFrame(text, { fin = true, opcode = 0x1, masked = true } = {}) {
  const payload = Buffer.from(text, "utf8");
  const first = (fin ? 0x80 : 0x00) | opcode;
  const header = Buffer.from([first, payload.length + (masked ? 0x80 : 0x00)]);
  if (!masked) return Buffer.concat([header, payload]);
  const mask = Buffer.from([0x11, 0x22, 0x33, 0x44]);
  const body = Buffer.alloc(payload.length);
  for (let i = 0; i < payload.length; i += 1) body[i] = payload[i] ^ mask[i % 4];
  return Buffer.concat([header, mask, body]);
}

function decodeServerFrame(bytes) {
  const reader = createFrameReader();
  const frames = reader.push(bytes);
  assert.equal(frames.length, 1, "one frame in, one frame out");
  return frames[0];
}

test("#522 acceptKey matches the RFC 6455 example for the canonical key", () => {
  assert.equal(acceptKey("dGhlIHNhbXBsZSBub25jZQ=="), "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=");
});

test("#522 a short server text frame encodes without a mask and round-trips", () => {
  const bytes = textFrame("hello");
  assert.equal(bytes.subarray(0, 2).toString("hex"), "8105", "FIN + text opcode, 7-bit length, no mask bit");
  const frame = decodeServerFrame(bytes);
  assert.equal(frame.opcode, 0x1);
  assert.equal(frame.payload.toString("utf8"), "hello");
});

test("#522 a frame over 125 bytes uses the 16-bit length form", () => {
  const body = "x".repeat(300);
  const bytes = textFrame(body);
  assert.equal(bytes[1], 126);
  assert.equal(bytes.readUInt16BE(2), 300);
  const frame = decodeServerFrame(bytes);
  assert.equal(frame.payload.toString("utf8"), body);
});

test("#522 a frame over 65535 bytes uses the 64-bit length form", () => {
  const body = "y".repeat(70_000);
  const bytes = textFrame(body);
  assert.equal(bytes[1], 127);
  assert.equal(Number(bytes.readBigUInt64BE(2)), 70_000);
  const frame = decodeServerFrame(bytes);
  assert.equal(frame.payload.toString("utf8"), body);
});

test("#522 a masked client frame decodes with its payload unmasked", () => {
  const reader = createFrameReader();
  const frames = reader.push(clientFrame(JSON.stringify({ type: "subscribe", topic: "run:20261109-101010-abc123" })));
  assert.equal(frames.length, 1);
  assert.equal(frames[0].opcode, 0x1);
  assert.deepEqual(JSON.parse(frames[0].payload.toString("utf8")), { type: "subscribe", topic: "run:20261109-101010-abc123" });
});

test("#522 a frame split across TCP chunks decodes only when complete", () => {
  const bytes = clientFrame("the whole message");
  const reader = createFrameReader();
  assert.deepEqual(reader.push(bytes.subarray(0, 5)), []);
  const frames = reader.push(bytes.subarray(5));
  assert.equal(frames.length, 1);
  assert.equal(frames[0].payload.toString("utf8"), "the whole message");
});

test("#522 two frames in one chunk and a ping in between all come out", () => {
  const bytes = Buffer.concat([clientFrame("one"), clientFrame("tick", { opcode: 0x9 }), clientFrame("two")]);
  const frames = createFrameReader().push(bytes);
  assert.deepEqual(frames.map((frame) => frame.opcode), [0x1, 0x9, 0x1]);
  assert.equal(frames[1].payload.toString("utf8"), "tick");
});

test("#522 a fragmented message reassembles in order", () => {
  const bytes = Buffer.concat([clientFrame("hel", { fin: false }), clientFrame("lo", { opcode: 0x0 })]);
  const frames = createFrameReader().push(bytes);
  assert.equal(frames.length, 1);
  assert.equal(frames[0].opcode, 0x1);
  assert.equal(frames[0].payload.toString("utf8"), "hello");
});

test("#522 a continuation with nothing to continue is a protocol error, not a guess", () => {
  assert.throws(() => createFrameReader().push(clientFrame("lo", { opcode: 0x0 })), WsFrameError);
});

test("#522 a frame declaring more than the byte limit is refused before the body arrives", () => {
  const header = Buffer.alloc(10);
  header[0] = 0x81;
  header[1] = 127;
  header.writeBigUInt64BE(BigInt(2_000_000), 2);
  assert.throws(() => createFrameReader().push(header), WsFrameError, /over the 1048576 limit/);
});

test("#522 parseRunTopic returns the id only for run topics that carry one", () => {
  assert.equal(parseRunTopic("run:20261109-101010-abc123"), "20261109-101010-abc123");
  assert.equal(parseRunTopic("run:"), null);
  assert.equal(parseRunTopic("tracker:watch"), null);
  assert.equal(parseRunTopic(undefined), null);
});

test("#522 a record transition projects onto the run-status frame data", () => {
  const record = {
    id: "20261109-101010-abc123",
    status: "failed",
    task: "ship the cockpit",
    createdAt: "2026-11-09T10:10:10.000Z",
    startedAt: "2026-11-09T10:10:11.000Z",
    closedAt: "2026-11-09T10:12:00.000Z",
    exitReason: "pi exited 1: boom",
    updatedAt: "2026-11-09T10:12:00.000Z",
  };
  assert.deepEqual(runStatusData(record), {
    kind: "run-status",
    id: "20261109-101010-abc123",
    status: "failed",
    startedAt: "2026-11-09T10:10:11.000Z",
    closedAt: "2026-11-09T10:12:00.000Z",
    exitReason: "pi exited 1: boom",
    updatedAt: "2026-11-09T10:12:00.000Z",
  });
  const open = { id: "20261109-101010-abc123", status: "running", startedAt: "2026-11-09T10:10:11.000Z" };
  assert.deepEqual(runStatusData(open), {
    kind: "run-status",
    id: "20261109-101010-abc123",
    status: "running",
    startedAt: "2026-11-09T10:10:11.000Z",
    closedAt: null,
    exitReason: null,
    updatedAt: null,
  });
});

test("#522 a transition encodes into the socket's event vocabulary", () => {
  const record = {
    id: "20261109-101010-abc123",
    status: "running",
    startedAt: "2026-11-09T10:10:11.000Z",
    updatedAt: "2026-11-09T10:10:12.000Z",
  };
  const frame = decodeServerFrame(runEventFrame("run:20261109-101010-abc123", record));
  assert.equal(frame.opcode, 0x1);
  assert.deepEqual(JSON.parse(frame.payload.toString("utf8")), {
    type: "event",
    topic: "run:20261109-101010-abc123",
    data: {
      kind: "run-status",
      id: "20261109-101010-abc123",
      status: "running",
      startedAt: "2026-11-09T10:10:11.000Z",
      closedAt: null,
      exitReason: null,
      updatedAt: "2026-11-09T10:10:12.000Z",
    },
  });
});

test("#522 an error frame carries the topic it failed for", () => {
  const frame = decodeServerFrame(runErrorFrame("run:nope", "unknown run 'nope'"));
  assert.deepEqual(JSON.parse(frame.payload.toString("utf8")), { type: "error", topic: "run:nope", error: "unknown run 'nope'" });
});

test("#522 pings are answered with pongs carrying the same payload", () => {
  const frame = decodeServerFrame(pongFrame(Buffer.from("hb")));
  assert.equal(frame.opcode, 0xa);
  assert.equal(frame.payload.toString("utf8"), "hb");
  assert.equal(decodeServerFrame(closeFrame()).opcode, 0x8);
});

test("#522 only the orchestrator's terminal statuses end a tail", () => {
  assert.deepEqual(["done", "failed", "cancelled"].filter((status) => !isTerminalStatus(status)), []);
  assert.deepEqual(["queued", "running", "waiting", "review"].filter((status) => isTerminalStatus(status)), []);
});
