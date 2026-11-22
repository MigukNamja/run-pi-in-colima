import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

export const INVENTORY_ENV = "AFK_CALL_INVENTORY";

const WATCHED_TOOLS = ["gh", "git", "curl", "wget"];

const GITHUB_CALL = new RegExp(`(^|[\\s;&|(\`"'])(${WATCHED_TOOLS.join("|")})(\\s|$)`);

const REDACTIONS = [
  [/gh[pousr]_[A-Za-z0-9]{20,}/g, "<redacted:token>"],
  [/github_pat_[A-Za-z0-9_]{20,}/g, "<redacted:token>"],
  [/(authorization["']?\s*[:=]\s*(?:(?:bearer|basic|token)\s+)?)[^\s'"]+/gi, "$1<redacted>"],
  [/(https?:\/\/)[^\s/@:]+:[^\s/@]+@/g, "$1<redacted>@"],
  [/(\b[A-Za-z0-9_]*(?:TOKEN|KEY|SECRET|PASSWORD)[A-Za-z0-9_]*=)[^\s'"]+/g, "$1<redacted>"],
];

export function redact(text) {
  return REDACTIONS.reduce((out, [pattern, to]) => out.replace(pattern, to), String(text));
}

function parsedLine(event) {
  if (event?.type !== "raw") return null;
  try {
    return JSON.parse(event.line);
  } catch {
    return null;
  }
}

export function inventoryRecord(event, now = () => new Date()) {
  const obj = parsedLine(event);
  if (obj?.type !== "tool_execution_start" || String(obj.toolName).toLowerCase() !== "bash") return null;
  const command = obj.args?.command;
  if (typeof command !== "string" || !GITHUB_CALL.test(command)) return null;
  return { at: now().toISOString(), origin: "agent", command: redact(command) };
}

export function newInventoryRecorder({ env, root, action = null, ticket = action?.mode === "ticket" ? (action.pick?.issue?.number ?? null) : null, now = () => new Date() }) {
  if (env?.[INVENTORY_ENV] !== "1") return () => {};
  const file = join(root, ".sandcastle", "logs", "call-inventory.jsonl");
  return (event) => {
    const record = inventoryRecord(event, now);
    if (record === null) return;
    try {
      mkdirSync(dirname(file), { recursive: true });
      appendFileSync(file, `${JSON.stringify({ ...record, ticket })}\n`);
    } catch {
      return;
    }
  };
}
