import { createHash } from "node:crypto";

import { TERMINAL_STATUSES } from "../../orchestrator/src/run-record.mjs";

const GUID_SUFFIX = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
export const OP_TEXT = 0x1;
export const OP_CLOSE = 0x8;
export const OP_PING = 0x9;
const OP_PONG = 0xa;
const DEFAULT_MAX_FRAME_BYTES = 1_048_576;
const RUN_TOPIC_PATTERN = /^run:(.+)$/;

export class WsFrameError extends Error {}

export function acceptKey(clientKey) {
  return createHash("sha1").update(`${clientKey}${GUID_SUFFIX}`).digest("base64");
}

export function textFrame(text) {
  return encodeFrame(OP_TEXT, Buffer.from(text, "utf8"));
}

export function pongFrame(payload) {
  return encodeFrame(OP_PONG, payload);
}

export function closeFrame() {
  return encodeFrame(OP_CLOSE);
}

function encodeFrame(opcode, payload = Buffer.alloc(0)) {
  const length = payload.length;
  let header;
  if (length <= 125) {
    header = Buffer.from([0x80 | opcode, length]);
  } else if (length <= 0xffff) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  return Buffer.concat([header, payload]);
}

function frameHeaderOf(buffer, maxFrameBytes) {
  if (buffer.length < 2) return null;
  let length = buffer[1] & 0x7f;
  let bodyOffset = 2;
  if (length === 126) {
    if (buffer.length < bodyOffset + 2) return null;
    length = buffer.readUInt16BE(bodyOffset);
    bodyOffset += 2;
  } else if (length === 127) {
    if (buffer.length < bodyOffset + 8) return null;
    const declared = buffer.readBigUInt64BE(bodyOffset);
    if (declared > BigInt(maxFrameBytes)) throw new WsFrameError(`websocket frame declares ${declared} bytes, over the ${maxFrameBytes} limit`);
    length = Number(declared);
    bodyOffset += 8;
  }
  return { fin: (buffer[0] & 0x80) !== 0, opcode: buffer[0] & 0x0f, masked: (buffer[1] & 0x80) !== 0, length, bodyOffset };
}

function frameBodyOf(buffer, header, maxFrameBytes) {
  if (header.length > maxFrameBytes) throw new WsFrameError(`websocket frame declares ${header.length} bytes, over the ${maxFrameBytes} limit`);
  const maskOffset = header.bodyOffset;
  const payloadOffset = maskOffset + (header.masked ? 4 : 0);
  const end = payloadOffset + header.length;
  if (buffer.length < end) return null;
  const payload = buffer.subarray(payloadOffset, end);
  if (!header.masked) return { payload, consumed: end };
  const mask = buffer.subarray(maskOffset, maskOffset + 4);
  const plain = Buffer.alloc(header.length);
  for (let i = 0; i < header.length; i += 1) plain[i] = payload[i] ^ mask[i % 4];
  return { payload: plain, consumed: end };
}

function foldFragment(fragments, header, payload, frames, maxFrameBytes) {
  if (!header.fin) {
    if (fragments) throw new WsFrameError("a fragmented frame started before the previous one finished");
    if (header.opcode === 0x0) throw new WsFrameError("a continuation frame arrived with no frame to continue");
    if (header.opcode >= 0x8) throw new WsFrameError(`control opcode ${header.opcode} must not be fragmented`);
    return { opcode: header.opcode, chunks: [payload] };
  }
  if (header.opcode !== 0x0) {
    frames.push({ opcode: header.opcode, payload });
    return null;
  }
  if (!fragments) throw new WsFrameError("a continuation frame arrived with no frame to continue");
  fragments.chunks.push(payload);
  const total = fragments.chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  if (total > maxFrameBytes) throw new WsFrameError(`reassembled frame is ${total} bytes, over the ${maxFrameBytes} limit`);
  frames.push({ opcode: fragments.opcode, payload: Buffer.concat(fragments.chunks) });
  return null;
}

export function createFrameReader({ maxFrameBytes = DEFAULT_MAX_FRAME_BYTES } = {}) {
  let buffer = Buffer.alloc(0);
  let fragments = null;
  const take = () => {
    const frames = [];
    for (;;) {
      const header = frameHeaderOf(buffer, maxFrameBytes);
      if (!header) break;
      const body = frameBodyOf(buffer, header, maxFrameBytes);
      if (!body) break;
      buffer = Buffer.from(buffer.subarray(body.consumed));
      fragments = foldFragment(fragments, header, body.payload, frames, maxFrameBytes);
    }
    return frames;
  };
  return {
    push(chunk) {
      buffer = buffer.length === 0 ? Buffer.from(chunk) : Buffer.concat([buffer, chunk]);
      return take();
    },
  };
}

export function parseRunTopic(topic) {
  if (typeof topic !== "string") return null;
  const hit = RUN_TOPIC_PATTERN.exec(topic);
  return hit ? hit[1] : null;
}

export function runStatusData(record) {
  return {
    kind: "run-status",
    id: record.id,
    status: record.status,
    startedAt: record.startedAt ?? null,
    closedAt: record.closedAt ?? null,
    exitReason: record.exitReason ?? null,
    updatedAt: record.updatedAt ?? null,
  };
}

export function runEventFrame(topic, record) {
  return textFrame(JSON.stringify({ type: "event", topic, data: runStatusData(record) }));
}

export function runErrorFrame(topic, error) {
  return textFrame(JSON.stringify({ type: "error", topic, error }));
}

export function isTerminalStatus(status) {
  return TERMINAL_STATUSES.includes(status);
}
