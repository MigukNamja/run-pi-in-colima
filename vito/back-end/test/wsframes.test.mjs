import { test } from "node:test";
import assert from "node:assert/strict";
import { acceptKey, closeFrame, createFrameReader, pongFrame, textFrame, WsFrameError } from "../src/wsframes.mjs";
import { clientFrame, decodeServerFrame } from "./wsframes-fixture.mjs";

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

test("#522 pings are answered with pongs carrying the same payload", () => {
  const frame = decodeServerFrame(pongFrame(Buffer.from("hb")));
  assert.equal(frame.opcode, 0xa);
  assert.equal(frame.payload.toString("utf8"), "hb");
  assert.equal(decodeServerFrame(closeFrame()).opcode, 0x8);
});
