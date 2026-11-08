import { appendFileSync, existsSync, readFileSync, truncateSync } from "node:fs";

export function readEvents(file) {
  if (!existsSync(file)) return [];
  const text = readFileSync(file, "utf8");
  const complete = text.endsWith("\n") ? text : text.slice(0, text.lastIndexOf("\n") + 1);
  const events = [];
  for (const line of complete.split("\n")) {
    if (!line.trim()) continue;
    try {
      events.push(JSON.parse(line));
    } catch (e) {
      throw new Error(`${file}: corrupt complete event line: ${e.message}`);
    }
  }
  return events;
}

export class EventLog {
  #file;
  #seq;

  constructor(file) {
    this.#file = file;
    this.#seq = 0;
  }

  static open(file) {
    const log = new EventLog(file);
    if (existsSync(file)) {
      const text = readFileSync(file, "utf8");
      if (!text.endsWith("\n")) {
        const lastNewline = text.lastIndexOf("\n");
        truncateSync(file, lastNewline === -1 ? 0 : lastNewline + 1);
      }
    }
    log.#seq = readEvents(file).reduce((max, event) => Math.max(max, Number(event?.seq) || 0), 0);
    return log;
  }

  get file() {
    return this.#file;
  }

  get lastSeq() {
    return this.#seq;
  }

  append(rawLine) {
    const line = typeof rawLine === "string" ? rawLine : String(rawLine);
    if (!line.trim()) return null;
    this.#seq += 1;
    appendFileSync(this.#file, `${JSON.stringify({ seq: this.#seq, line })}\n`);
    return this.#seq;
  }
}
