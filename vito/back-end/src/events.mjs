import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";

export const REPLAY_MAX_LINES = 2000;
export const REPLAY_MAX_BYTES = 512 * 1024;
export const TAIL_MAX_BYTES = 1024 * 1024;

export class EventTailer {
  #file;
  #offset;
  #maxBytes;

  constructor(file, { startOffset = null, maxBytes = TAIL_MAX_BYTES } = {}) {
    this.#file = file;
    this.#maxBytes = maxBytes;
    this.#offset = startOffset ?? (existsSync(file) ? statSync(file).size : 0);
  }

  get file() {
    return this.#file;
  }

  get offset() {
    return this.#offset;
  }

  poll() {
    if (!existsSync(this.#file)) {
      this.#offset = 0;
      return [];
    }
    const size = statSync(this.#file).size;
    if (size < this.#offset) this.#offset = 0;
    if (size === this.#offset) return [];
    const wanted = Math.min(size - this.#offset, this.#maxBytes);
    const text = readChunk(this.#file, this.#offset, this.#offset + wanted);
    const cut = text.lastIndexOf("\n");
    if (cut === -1) return [];
    const complete = text.slice(0, cut + 1);
    this.#offset += Buffer.byteLength(complete, "utf8");
    return parseEventLines(complete, this.#file);
  }
}

export function readChunk(file, start, end) {
  const fd = openSync(file, "r");
  try {
    const buffer = Buffer.alloc(end - start);
    let filled = 0;
    while (filled < buffer.length) {
      const read = readSync(fd, buffer, filled, buffer.length - filled, start + filled);
      if (read <= 0) break;
      filled += read;
    }
    return buffer.toString("utf8", 0, filled);
  } finally {
    closeSync(fd);
  }
}

export function parseEventFrame(rawLine, file) {
  let frame;
  try {
    frame = JSON.parse(rawLine);
  } catch (e) {
    throw new Error(`${file}: corrupt complete event line: ${e.message}`);
  }
  const seq = Number(frame?.seq);
  if (!Number.isFinite(seq) || seq < 1) {
    throw new Error(`${file}: event line without a usable seq: ${rawLine.slice(0, 120)}`);
  }
  return { seq, raw: rawLine };
}

export function parseEventLines(text, file) {
  const frames = [];
  for (const line of text.split("\n")) {
    if (!line) continue;
    frames.push(parseEventFrame(line, file));
  }
  return frames;
}

export function lastEventFrames(file, { maxLines = REPLAY_MAX_LINES, maxBytes = REPLAY_MAX_BYTES } = {}) {
  if (!existsSync(file)) return [];
  const size = statSync(file).size;
  if (size === 0) return [];
  const start = Math.max(0, size - maxBytes);
  const text = readChunk(file, start, size);
  const lines = text.split("\n");
  if (start > 0) lines.shift();
  lines.pop();
  return lines.slice(-maxLines).filter((line) => line !== "").map((line) => parseEventFrame(line, file));
}

export function sseFrame(frame) {
  return `id: ${frame.seq}\ndata: ${frame.raw}\n\n`;
}

export function sseStatus(status) {
  return `event: status\ndata: ${JSON.stringify({ status })}\n\n`;
}

export function sseHeartbeat() {
  return ": ping\n\n";
}
