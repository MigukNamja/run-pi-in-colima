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
import { strict as assert } from "node:assert";
import { SANDBOX_ROOT } from "./humanonlymounts.mjs";

const DENIAL = /read-?only file system|EROFS|device or resource busy|EBUSY|operation not permitted/i;

const WRITE_TOOLS = new Set(["write", "edit", "multiedit", "multi_edit", "patch", "apply_patch", "str_replace", "replace"]);

const WRITE_COMMAND = /(^|[\s;|&(])(?:>>?|tee|cp|mv|rm|rmdir|sed\s+-i|truncate|touch|install|ln|chmod|chown|patch|git\s+mv|git\s+rm)(?=[\s'"`]|$)/;

function writeIntent(name, args) {
  const tool = String(name ?? "").toLowerCase();
  const command = String(args ?? "");
  assert(tool === tool.toLowerCase(), `writeIntent matched the tool ${JSON.stringify(name)} as ${JSON.stringify(tool)}; a transcript spells tool names either case, so the name is compared in one case`);
  const intent = WRITE_TOOLS.has(tool) || WRITE_COMMAND.test(command);
  assert(typeof intent === "boolean", `writeIntent read the tool ${tool} over ${command.length} characters of arguments as ${JSON.stringify(intent)}; a call is write-shaped or it is not`);
  return intent;
}

function textOf(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts = content.map((part) => (typeof part === "string" ? part : (part?.text ?? part?.content ?? "")));
  const text = parts.join("");
  assert(parts.length === content.length, `textOf rendered ${content.length} content parts as ${parts.length} pieces of text; every part contributes exactly one, so none is dropped on the way to the denial`);
  assert(typeof text === "string", `textOf rendered ${content.length} parts of content as ${typeof text}; a toolResult's evidence is the text the denial is read out of`);
  return text;
}

function resultOf(entry) {
  const message = entry?.message ?? entry;
  const isResult = message?.role === "toolResult" || message?.role === "tool" || message?.type === "toolResult";
  if (!isResult) return null;
  const result = {
    id: message.toolCallId ?? message.tool_call_id ?? "",
    isError: message.isError === true,
    text: `${textOf(message.content)}${textOf(message.output)}`,
  };
  assert(typeof result.isError === "boolean", `resultOf read the error flag as ${JSON.stringify(result.isError)} — it is the transcript entry's own isError compared to true, so the entry parseTranscripts collected is the value to fix`);
  assert(typeof result.text === "string", `resultOf collected ${result.text.length} characters of evidence as ${typeof result.text} — textOf joins the entry's content and output, so that join is the code to change before the denial is matched against it`);
  return result;
}

function toolCallOf(block) {
  if (block?.type !== "toolCall" && block?.type !== "tool_call") return null;
  const id = block.id ?? block.toolCallId;
  if (!id) return null;
  const call = { id, name: String(block.name ?? block.toolName ?? ""), text: JSON.stringify(block.arguments ?? block.args ?? {}) };
  assert(call.id !== "", `toolCallOf recorded a call under id ${JSON.stringify(call.id)}; refusedWrite joins a refusal to its call on that id, so one that names nothing is not recorded`);
  assert(call.text !== "", `toolCallOf serialised the block's arguments as ${call.text.length} characters; the matcher reads a call's arguments as one string, and an absent argument set still serialises`);
  return call;
}

function collectCalls(entry, calls) {
  assert(calls instanceof Map, `collectCalls records into a ${typeof calls}; the session's tool calls are held in one Map keyed by call id`);
  const message = entry?.message ?? entry;
  if (message?.role !== "assistant" || !Array.isArray(message?.content)) return false;
  const seen = calls.size;
  for (const block of message.content) {
    const call = toolCallOf(block);
    if (call) calls.set(call.id, { name: call.name, text: call.text });
  }
  assert(calls.size >= seen, `collectCalls left the call map at ${calls.size} entries after reading ${seen}; recording a tool call never drops one already recorded`);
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
  assert(calls instanceof Map, `parseTranscripts returns its calls in ${typeof calls}, keyed by call id; refusedWrite correlates a result with the call that produced it through that key`);
  assert(results.every((r) => typeof r.text === "string"), `parseTranscripts collected ${results.length} results; every one carries the text the denial is matched against`);
  return { calls, results };
}

function targetsOf(surface) {
  const declared = surface?.dirs ?? [];
  const declaredFiles = surface?.files ?? [];
  const dirs = [];
  const bare = [];
  for (const d of declared) {
    const trimmed = d.replace(/\/+$/, "");
    dirs.push(`${trimmed}/`);
    bare.push(trimmed);
  }
  assert(dirs.length === bare.length, `targetsOf locked ${dirs.length} directories beside ${bare.length} names; each locked directory is searched by its path and named by that same path without its trailing slash`);
  assert(dirs.every((d) => d.endsWith("/")), `targetsOf searched ${JSON.stringify(dirs)}; every locked directory is searched by a key that ends in a slash, so a nested path matches its own directory`);
  return { dirs, bare, files: [...declaredFiles] };
}

function tokenFrom(text, at) {
  assert(typeof text === "string", `tokenFrom read the token at ${at} out of ${typeof text}; the denial's text is what the path is read out of`);
  assert(Number.isInteger(at), `tokenFrom read the token at ${JSON.stringify(at)}; the position comes from indexOf, so it is a whole number of characters`);
  const match = /^[^\s'"`,;:()<>[\]]+/.exec(text.slice(at));
  return match ? match[0] : "";
}

function normalizeToken(token) {
  const t = String(token ?? "").trim();
  const normalized = (t.startsWith(`${SANDBOX_ROOT}/`) ? t.slice(SANDBOX_ROOT.length + 1) : t).replace(/^\.\//, "");
  assert(typeof normalized === "string", `normalizeToken rendered ${t.length} characters of token as ${typeof normalized} — the token is tokenFrom's match over the denial's text and SANDBOX_ROOT is a mount path, so one of those two is the value to fix`);
  assert(normalized.length <= t.length, `normalizeToken rendered ${t.length} characters of token as ${normalized.length}, longer than the token it started from — the only edits above are the SANDBOX_ROOT prefix and a leading ./, so that strip is the code to change`);
  return normalized;
}

function matchTarget(text, targets) {
  const dirs = targets.dirs;
  const bare = targets.bare;
  assert(dirs.length === bare.length, `matchTarget searched ${dirs.length} locked directories and named them ${bare.length}; every locked directory is searched by its path and named by that same path without its trailing slash`);
  assert(Array.isArray(targets.files), `matchTarget walked ${typeof targets.files} of locked files; the surface's files arrive as one list beside its directories`);
  let best = null;
  const consider = (at, target, fallback) => {
    if (at < 0) return;
    const taken = best;
    if (taken && at >= taken.at) return;
    best = { at, target, hit: normalizeToken(tokenFrom(text, at)) || fallback };
    assert(taken === null || best.at < taken.at, `consider took position ${at} over ${JSON.stringify(taken?.at)}; the match it keeps is the leftmost in the denial's text`);
    assert(best.at === at, `consider recorded position ${best.at} for ${JSON.stringify(target)}; the match it keeps names the position it was found at`);
  };
  for (let i = 0; i < dirs.length; i += 1) consider(text.indexOf(dirs[i]), dirs[i], bare[i]);
  for (const f of targets.files) consider(text.indexOf(f), f, f);
  return best;
}

function refusedWrite(result, targets, calls) {
  assert(typeof result.text === "string", `refusedWrite weighed a toolResult whose evidence is ${typeof result.text}; the evidence is the text the mount refusal is matched against`);
  assert(calls instanceof Map, `refusedWrite correlated against a ${typeof calls}; the session's tool calls are held in one Map keyed by call id`);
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
    if (match) {
      assert(args.includes(match.hit), `attemptedWrite reported ${JSON.stringify(match.hit)} from ${args.length} characters of an attempt's arguments; the path it reports is named in the arguments that produced it`);
      assert(targets.dirs.includes(match.target) || targets.files.includes(match.target), `attemptedWrite acted on ${JSON.stringify(match.target)}; only a locked path is a denial, so the target it acted on is one the surface locked`);
      return match.hit;
    }
  }
  return null;
}

export function humanOnlyDenial({ surface, transcripts = [], attempts = [] } = {}) {
  const targets = targetsOf(surface);
  const { calls, results } = parseTranscripts(transcripts);
  assert(calls instanceof Map, `humanOnlyDenial correlated against ${typeof calls}; the session's tool calls are held in one Map keyed by call id`);
  assert(Array.isArray(results), `humanOnlyDenial walked ${typeof results} tool results; every refusal in the transcripts is weighed in the order it was recorded`);
  for (const result of results) {
    const hit = refusedWrite(result, targets, calls);
    if (hit) return hit;
  }
  return attemptedWrite(attempts, targets);
}