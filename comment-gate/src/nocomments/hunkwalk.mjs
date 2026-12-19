import assert from "node:assert/strict";
import { decodeSidePath } from "./git.mjs";

const FILE_HEADER_RE = /^diff --git /;
const DEV_NULL_HEADER = "+++ /dev/null";
const ADDED_HEADER_RE = /^\+\+\+ (.*)$/;
const REMOVED_HEADER_RE = /^--- (.*)$/;
const RENAMED_TO_RE = /^rename to (.*)$/;
const HUNK_HEADER_RE = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/;
const HUNK_SHAPED_RE = /^@@ /;

export function classifyDiffLine(raw) {
  assert(typeof raw === "string", `classifyDiffLine reads ${typeof raw} as one line of git's diff, and every gate walks the split of the diff text it ran, so each line it sees is a string`);
  const ev = eventFor(raw);
  assert(ev === null || (typeof ev.kind === "string" && ev.kind !== ""), `classifyDiffLine built the event ${JSON.stringify(ev)} for the line ${JSON.stringify(raw)}, and an event with no kind routes to no gate`);
  return ev;
}

function eventFor(raw) {
  assert(typeof raw === "string", `eventFor reads ${typeof raw} as one line of git's diff; classifyDiffLine asserted the line is a string before it walks the shapes below`);
  if (FILE_HEADER_RE.test(raw)) return { kind: "file" };
  if (raw === DEV_NULL_HEADER) return { kind: "dev-null" };
  const added = sideHeader(raw, ADDED_HEADER_RE, "b/", "b-header");
  if (added !== null) return added;
  const hunk = hunkEvent(raw);
  if (hunk !== null) return hunk;
  const renamed = raw.match(RENAMED_TO_RE);
  if (renamed !== null) {
    const path = decodeSidePath(renamed[1], "");
    assert(typeof path === "string", `the rename line ${JSON.stringify(raw)} decoded to ${typeof path}, and a renamed file keyed by anything but its new path is a file the gates read twice or never`);
    return { kind: "rename-to", path };
  }
  const removed = sideHeader(raw, REMOVED_HEADER_RE, "a/", "a-header");
  if (removed !== null) return removed;
  return raw.startsWith("+") ? { kind: "plus" } : null;
}

function sideHeader(raw, re, prefix, kind) {
  assert(typeof raw === "string" && re instanceof RegExp, `sideHeader reads ${typeof raw} against ${re instanceof RegExp ? "a header shape" : typeof re} for the ${JSON.stringify(prefix)} side, and both halves come from the same diff line`);
  const m = raw.match(re);
  if (m === null) return null;
  const path = decodeSidePath(m[1], prefix);
  assert(path === null || typeof path === "string", `the ${JSON.stringify(prefix)} header ${JSON.stringify(raw)} decoded to ${typeof path}, and a path that is neither null nor a string keys the changed file nowhere`);
  return path === null ? null : { kind, path };
}

function hunkEvent(raw) {
  assert(typeof raw === "string", `hunkEvent reads ${typeof raw} as one line of git's diff; it runs after the header shapes and before the added-line fall-through`);
  const m = raw.match(HUNK_HEADER_RE);
  if (m === null) return HUNK_SHAPED_RE.test(raw) ? { kind: "bad-hunk" } : null;
  const ev = { kind: "hunk", start: Number(m[1]), count: m[2] === undefined ? 1 : Number(m[2]) };
  assert(Number.isInteger(ev.start) && ev.start >= 0 && Number.isInteger(ev.count) && ev.count >= 0, `hunkEvent read the header ${JSON.stringify(raw)} as start ${ev.start} over ${ev.count} line(s), and a start or count outside the integers git writes anchors added lines where the diff never touched`);
  return ev;
}

export const NAMED_KINDS = new Set(["b-header", "a-header", "rename-to"]);
