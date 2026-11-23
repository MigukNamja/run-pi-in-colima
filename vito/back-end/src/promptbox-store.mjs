import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { StewardHttpError } from "./supervisor.mjs";

export const ITEM_KINDS = ["chat", "action", "question"];

export const itemListeners = new Set();

function announce(runsDir, id, item) {
  for (const listener of itemListeners) listener(runsDir, id, item);
}

export function promptBoxDir(runsDir, id) {
  return join(runsDir, id, "promptbox");
}

export function ensurePromptBox(runsDir, id) {
  const dir = promptBoxDir(runsDir, id);
  mkdirSync(join(dir, "files"), { recursive: true });
  return dir;
}

export function readItems(runsDir, id) {
  const file = join(promptBoxDir(runsDir, id), "items.ndjson");
  if (!existsSync(file)) return [];
  const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
  const byId = new Map();
  for (const line of lines) {
    try {
      const item = JSON.parse(line);
      byId.set(item.id, item);
    } catch {
      continue;
    }
  }
  return [...byId.values()];
}

function writeLine(dir, item) {
  const file = join(dir, "items.ndjson");
  const prior = existsSync(file) ? readFileSync(file, "utf8") : "";
  const torn = prior !== "" && !prior.endsWith("\n");
  appendFileSync(file, `${torn ? "\n" : ""}${JSON.stringify(item)}\n`);
}

export function replaceItem(runsDir, id, item) {
  writeLine(ensurePromptBox(runsDir, id), item);
  announce(runsDir, id, item);
  return item;
}

export function appendItem(runsDir, id, input) {
  const dir = ensurePromptBox(runsDir, id);
  const items = readItems(runsDir, id);
  const key = input.idempotencyKey;
  if (key !== undefined) {
    const prior = items.find((item) => item.idempotencyKey === key);
    if (prior) return { item: prior, created: false };
  }
  const item = {
    id: randomUUID(),
    seq: Math.max(0, ...items.map((i) => i.seq)) + 1,
    kind: input.kind,
    body: input.body,
    createdAt: new Date().toISOString(),
    ...(key === undefined ? {} : { idempotencyKey: key }),
  };
  writeLine(dir, item);
  announce(runsDir, id, item);
  return { item, created: true };
}

export function readMemory(runsDir, id) {
  const file = join(promptBoxDir(runsDir, id), "memory.json");
  if (!existsSync(file)) return { memory: "" };
  return JSON.parse(readFileSync(file, "utf8"));
}

export function readMemoryEntries(runsDir, id) {
  const file = join(promptBoxDir(runsDir, id), "memory-entries.json");
  if (!existsSync(file)) return [];
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return [];
  }
}

export function writeMemoryEntries(runsDir, id, entries) {
  const dir = ensurePromptBox(runsDir, id);
  const tmp = join(dir, "memory-entries.json.tmp");
  writeFileSync(tmp, JSON.stringify(entries));
  renameSync(tmp, join(dir, "memory-entries.json"));
  return entries;
}

export function writeMemory(runsDir, id, memory) {
  const dir = ensurePromptBox(runsDir, id);
  const next = { memory, updatedAt: new Date().toISOString() };
  const tmp = join(dir, "memory.json.tmp");
  writeFileSync(tmp, JSON.stringify(next));
  renameSync(tmp, join(dir, "memory.json"));
  return next;
}

export function parseMessage(parsed) {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new StewardHttpError(400, "message body must be a JSON object");
  }
  if (!ITEM_KINDS.includes(parsed.kind)) {
    throw new StewardHttpError(400, `'kind' must be one of ${ITEM_KINDS.join(", ")}`);
  }
  if (parsed.body === undefined || parsed.body === null) {
    throw new StewardHttpError(400, "'body' is required");
  }
  const key = parsed.idempotencyKey;
  if (key !== undefined && (typeof key !== "string" || !key.trim())) {
    throw new StewardHttpError(400, "'idempotencyKey' must be a non-empty string when given");
  }
  return { kind: parsed.kind, body: parsed.body, idempotencyKey: key };
}
