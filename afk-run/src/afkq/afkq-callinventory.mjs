import assert from "node:assert/strict";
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
  assert(typeof text === "string", `redact is the last step between the command the agent typed and the line appended to the call inventory, and it was handed ${typeof text}, which would be stringified and logged as the call, so the inventory would hold a command whose secret shapes it never saw`);
  const out = REDACTIONS.reduce((acc, [pattern, to]) => acc.replace(pattern, to), String(text));
  assert(typeof out === "string", `redact hands the record's command field the command every secret shape has been stripped out of, and the last replacement answered it ${typeof out}, so the inventory would carry a call that is not the one that ran`);
  return out;
}

export function inventoryRecord(event, now = () => new Date()) {
  assert(typeof event === "object" && event !== null, `inventoryRecord reads the runner's stream event for the tool calls the agent typed, and it was handed ${typeof event}, so the inventory would record nothing for a session that did make calls`);
  let obj = null;
  if (event.type === "raw") {
    try {
      obj = JSON.parse(event.line);
    } catch {
      obj = null;
    }
  }
  assert(typeof now === "function", `inventoryRecord stamps every recorded call with now().toISOString(), and the recorder was built with ${typeof now} as its clock, so the inventory would hold calls with no time the night ran them`);
  if (obj?.type !== "tool_execution_start" || String(obj.toolName).toLowerCase() !== "bash") return null;
  const command = obj.args?.command;
  if (typeof command !== "string" || !GITHUB_CALL.test(command)) return null;
  return { at: now().toISOString(), origin: "agent", command: redact(command) };
}

export function newInventoryRecorder({ env, root, action = null, ticket = action?.mode === "ticket" ? (action.pick?.issue?.number ?? null) : null, now = () => new Date() }) {
  if (env?.[INVENTORY_ENV] !== "1") return () => {};
  assert(typeof root === "string" && root.length > 0, `the recorder appends every recorded call to ${JSON.stringify(root)}/.sandcastle/logs/call-inventory.jsonl, and an empty root would resolve that against the process's working directory, so the inventory would land outside the tree it inventoryes`);
  assert(ticket === null || Number.isInteger(ticket), `the recorder tags every line it writes with the ticket ${JSON.stringify(ticket)} the call was made for, and the tag comes from the pick's issue number, so anything else tags a call to a ticket the queue never picked`);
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
