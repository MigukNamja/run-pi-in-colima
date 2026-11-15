import { createFrameReader } from "../src/wsframes.mjs";
import assert from "node:assert/strict";

export function clientFrame(text, { fin = true, opcode = 0x1, masked = true } = {}) {
  const payload = Buffer.from(text, "utf8");
  const first = (fin ? 0x80 : 0x00) | opcode;
  const header = Buffer.from([first, payload.length + (masked ? 0x80 : 0x00)]);
  if (!masked) return Buffer.concat([header, payload]);
  const mask = Buffer.from([0x11, 0x22, 0x33, 0x44]);
  const body = Buffer.alloc(payload.length);
  for (let i = 0; i < payload.length; i += 1) body[i] = payload[i] ^ mask[i % 4];
  return Buffer.concat([header, mask, body]);
}

export function decodeServerFrame(bytes) {
  const reader = createFrameReader();
  const frames = reader.push(bytes);
  assert.equal(frames.length, 1, "one frame in, one frame out");
  return frames[0];
}
