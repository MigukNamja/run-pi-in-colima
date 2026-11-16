#!/usr/bin/env node
/**
 * Seam: a session transcript -> the write the human-only lock refused (#698).
 *
 * The mount (humanonlymounts.mjs) is the wall; this module is the evidence
 * that the wall fired, read from the session's own transcript. It answers one
 * question for the queue: did this session try to write a locked path and get
 * a mount refusal back? It returns the repo-relative path, or `null`.
 *
 * Evidence must be causally tied, never guessed: a `toolResult` carrying a
 * mount-refusal token AND a locked target, correlated by call id with the
 * `toolCall` that itself addressed a locked target, and either errored or
 * mutation-shaped (a denial a command swallowed with `|| true` still counts).
 * A successful read that merely quotes the error, an errored call that never
 * addressed the target, and a result with no matching call are all ambiguous —
 * they return `null` and the ordinary failure classification stands.
 *
 * The `attempts` fallback exists for one case only: a run that rejected before
 * any transcript was readable, where the runner still saw the tool calls. It
 * requires a write-shaped call naming a locked target; the queue applies it
 * only to a rejection that is the session going silent, never to an
 * infrastructure failure (an attempt is not proof the wall fired).
 */
import { SANDBOX_ROOT } from "./humanonlymounts.mjs";

const DENIAL = /read-?only file system|EROFS|device or resource busy|EBUSY|operation not permitted/i;

const WRITE_TOOLS = new Set(["write", "edit", "multiedit", "multi_edit", "patch", "apply_patch", "str_replace", "replace"]);

const WRITE_COMMAND = /(^|[\s;|&(])(?:>>?|tee|cp|mv|rm|rmdir|sed\s+-i|truncate|touch|install|ln|chmod|chown|patch|git\s+mv|git\s+rm)(?=[\s'"`]|$)/;

function writeIntent(name, args) {
  return WRITE_TOOLS.has(String(name ?? "").toLowerCase()) || WRITE_COMMAND.test(String(args ?? ""));
}

function textOf(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((part) => (typeof part === "string" ? part : (part?.text ?? part?.content ?? ""))).join("");
}

function resultOf(entry) {
  const message = entry?.message ?? entry;
  const isResult = message?.role === "toolResult" || message?.role === "tool" || message?.type === "toolResult";
  if (!isResult) return null;
  return {
    id: message.toolCallId ?? message.tool_call_id ?? "",
    isError: message.isError === true,
    text: `${textOf(message.content)}${textOf(message.output)}`,
  };
}

function toolCallOf(block) {
  if (block?.type !== "toolCall" && block?.type !== "tool_call") return null;
  const id = block.id ?? block.toolCallId;
  if (!id) return null;
  return { id, name: String(block.name ?? block.toolName ?? ""), text: JSON.stringify(block.arguments ?? block.args ?? {}) };
}

function collectCalls(entry, calls) {
  const message = entry?.message ?? entry;
  if (message?.role !== "assistant" || !Array.isArray(message?.content)) return false;
  for (const block of message.content) {
    const call = toolCallOf(block);
    if (call) calls.set(call.id, { name: call.name, text: call.text });
  }
  return true;
}

function parseTranscripts(transcripts) {
  const calls = new Map();
  const results = [];
  for (const raw of transcripts) {
    for (const line of String(raw ?? "").split("\n")) {
      if (line.trim() === "") continue;
      let entry;
      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }
      if (collectCalls(entry, calls)) continue;
      const result = resultOf(entry);
      if (result) results.push(result);
    }
  }
  return { calls, results };
}

function targetsOf(surface) {
  return {
    dirs: (surface?.dirs ?? []).map((d) => d.replace(/\/+$/, "") + "/"),
    files: [...(surface?.files ?? [])],
  };
}

function tokenFrom(text, at) {
  const match = /^[^\s'"`,;:()<>[\]]+/.exec(text.slice(at));
  return match ? match[0] : "";
}

function normalizeToken(token) {
  const t = String(token ?? "").trim();
  return (t.startsWith(`${SANDBOX_ROOT}/`) ? t.slice(SANDBOX_ROOT.length + 1) : t).replace(/^\.\//, "");
}

function matchTarget(text, targets) {
  let best = null;
  const consider = (at, target, fallback) => {
    if (at < 0) return;
    if (best && at >= best.at) return;
    best = { at, target, hit: normalizeToken(tokenFrom(text, at)) || fallback };
  };
  for (const d of targets.dirs) consider(text.indexOf(d), d, d.slice(0, -1));
  for (const f of targets.files) consider(text.indexOf(f), f, f);
  return best;
}

function refusedWrite(result, targets, calls) {
  if (!DENIAL.test(result.text)) return null;
  const match = matchTarget(result.text, targets);
  if (!match) return null;
  const call = calls.get(result.id);
  if (!call) return null;
  if (!result.isError && !writeIntent(call.name, call.text)) return null;
  if (!matchTarget(call.text, targets)) return null;
  return match.hit;
}

function attemptedWrite(attempts, targets) {
  for (const attempt of attempts) {
    const args = String(attempt?.args ?? "");
    if (!writeIntent(attempt?.name, args)) continue;
    const match = matchTarget(args, targets);
    if (match) return match.hit;
  }
  return null;
}

export function humanOnlyDenial({ surface, transcripts = [], attempts = [] } = {}) {
  const targets = targetsOf(surface);
  const { calls, results } = parseTranscripts(transcripts);
  for (const result of results) {
    const hit = refusedWrite(result, targets, calls);
    if (hit) return hit;
  }
  return attemptedWrite(attempts, targets);
}
