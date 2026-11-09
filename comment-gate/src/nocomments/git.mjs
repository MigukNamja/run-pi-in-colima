/**
 * git.mjs — the comment gate's git plumbing: process execution, repo root,
 * name-status and -U0 diff parsing (with C-quoted path decoding, #297),
 * added-line ranges, and index-content reads. `check --staged` and
 * `check --base` are its only consumers; whole-file mode never spawns git
 * beyond the root probe and `ls-files`. The index read is a snapshot:
 * one `cat-file --batch` over every requested path (#489), with the
 * per-path worktree fallback preserved for paths the batch cannot resolve
 * (unmerged entries) — the same trigger the per-path read used.
 */

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export function git(args, { input } = {}) {
  const r = spawnSync("git", args, { input, maxBuffer: 256 * 1024 * 1024 });
  return { status: r.status, stdout: r.stdout, stderr: (r.stderr || "").toString() };
}

export function repoRoot() {
  const r = git(["rev-parse", "--show-toplevel"]);
  if (r.status !== 0) throw new Error(`not a git repository: ${r.stderr.trim()}`);
  return r.stdout.toString().trim();
}

export function nameStatusPaths(diffArgs) {
  const r = git(diffArgs);
  if (r.status !== 0) throw new Error(`git diff failed: ${r.stderr.trim()}`);
  return parseNameStatus(r.stdout.toString("utf8"));
}

function parseNameStatus(out) {
  const records = out.split("\0").filter((s) => s !== "");
  const outPaths = [];
  let idx = 0;
  while (idx < records.length) {
    const status = records[idx];
    idx++;
    const step = nameStatusRecord(outPaths, records, idx, status);
    if (step.stop) break;
    idx = step.idx;
  }
  return outPaths.filter((e) => e.status !== "D" && e.dst);
}

function nameStatusRecord(outPaths, records, idx, status) {
  if (/^[RC]/.test(status)) {
    outPaths.push({ status, dst: records[idx + 1] });
    return { idx: idx + 2 };
  }
  if (/^[AMD]/.test(status)) {
    outPaths.push({ status, dst: records[idx] });
    return { idx: idx + 1 };
  }
  return { idx, stop: true };
}

/**
 * Decode git's C-quoted path form ("b/\350\251\225.sh") back to the raw path:
 * backslash escapes (\" \\ \t \n \r \f \v \a \b) plus 3-digit octal byte
 * escapes for everything git refuses to emit literally (non-ASCII under the
 * default core.quotepath, quote characters, backslashes, control bytes).
 * Octal escapes are raw BYTES, so the result is re-decoded as UTF-8 — the
 * same decode the -z name-status side gets — letting both sides meet on one
 * key. (#297: an undecoded header yields no ranges, so every banned span in
 * a quoted-path file was skipped and its hunks misattributed.)
 */
export function unquoteCStyle(quoted) {
  const bytes = [];
  let k = 0;
  while (k < quoted.length) {
    if (quoted[k] !== "\\") {
      pushCharBytes(bytes, quoted, k);
      k++;
      continue;
    }
    k = decodeEscape(quoted, k, bytes);
  }
  return Buffer.from(bytes).toString("utf8");
}

function pushCharBytes(bytes, quoted, k) {
  const code = quoted.charCodeAt(k);
  if (code < 0x80) {
    bytes.push(code);
    return;
  }
  for (const b of Buffer.from(quoted[k], "utf8")) bytes.push(b);
}

const C_SIMPLE_ESCAPES = new Map([
  ['"', 0x22], ["\\", 0x5c], ["t", 0x09], ["n", 0x0a], ["r", 0x0d],
  ["f", 0x0c], ["v", 0x0b], ["a", 0x07], ["b", 0x08],
]);

function decodeEscape(quoted, k, bytes) {
  const e = quoted[k + 1];
  if (e === undefined) {
    bytes.push(0x5c);
    return k + 1;
  }
  const simple = C_SIMPLE_ESCAPES.get(e);
  if (simple !== undefined) {
    bytes.push(simple);
    return k + 2;
  }
  if (/[0-7]/.test(e)) return decodeOctalEscape(quoted, k + 1, bytes);
  bytes.push(0x5c, e.charCodeAt(0));
  return k + 2;
}

function decodeOctalEscape(quoted, start, bytes) {
  let k = start;
  let oct = "";
  while (k < quoted.length && oct.length < 3 && /[0-7]/.test(quoted[k])) oct += quoted[k++];
  bytes.push(parseInt(oct, 8) & 0xff);
  return k;
}

export function addedRangesFromDiff(diffArgs) {
  const r = git(diffArgs);
  if (r.status !== 0) throw new Error(`git diff failed: ${r.stderr.trim()}`);
  return collectAddedRanges(r.stdout.toString("utf8"));
}

function collectAddedRanges(diffOut) {
  const ranges = new Map();
  let current = null;
  for (const raw of diffOut.split("\n")) {
    current = addedRangeLine(ranges, current, raw);
  }
  return ranges;
}

function addedRangeLine(ranges, current, raw) {
  const file = diffFileHeader(raw);
  if (file !== null) {
    if (!ranges.has(file)) ranges.set(file, []);
    return file;
  }
  const hunk = addedHunkRange(raw);
  if (hunk !== null && current) ranges.get(current).push(hunk);
  return current;
}

function diffFileHeader(raw) {
  const m = raw.match(/^\+\+\+ (?:"b\/(.*)"|b\/(.+))$/);
  if (!m) return null;
  return m[1] !== undefined ? unquoteCStyle(m[1]) : m[2];
}

function addedHunkRange(raw) {
  const m = raw.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/);
  if (!m) return null;
  const start = parseInt(m[1], 10);
  const count = m[2] === undefined ? 1 : parseInt(m[2], 10);
  if (count <= 0) return null;
  return [start, start + count - 1];
}

export function inRanges(ranges, line) {
  return ranges.some(([a, b]) => line >= a && line <= b);
}

export function stagedContents(root, paths) {
  const unique = [...new Set(paths)];
  if (unique.length === 0) return new Map();
  const refs = unique.map((p) => `:${p}`);
  const r = git(["cat-file", "--batch"], { input: Buffer.from(`${refs.join("\n")}\n`, "utf8") });
  if (r.status !== 0) throw new Error(`git cat-file --batch failed: ${r.stderr.trim()}`);
  return withWorktreeFallback(root, parseBatchContents(unique, r.stdout));
}

function parseBatchContents(paths, batchOut) {
  const contents = new Map();
  let pos = 0;
  for (const p of paths) {
    const nl = batchOut.indexOf(0x0a, pos);
    if (nl < 0) throw new Error("git cat-file --batch ended early");
    const header = batchOut.toString("utf8", pos, nl);
    pos = nl + 1;
    if (header.endsWith(" missing")) {
      contents.set(p, null);
      continue;
    }
    const size = Number(header.slice(header.lastIndexOf(" ") + 1));
    if (!(size >= 0) || pos + size > batchOut.length) throw new Error("git cat-file --batch malformed response");
    contents.set(p, batchOut.toString("utf8", pos, pos + size));
    pos += size + 1;
  }
  return contents;
}

function withWorktreeFallback(root, contents) {
  for (const [p, got] of contents) {
    if (got !== null) continue;
    try {
      contents.set(p, readFileSync(join(root, p), "utf8"));
    } catch {
      throw new Error(`cannot read staged content for ${p}: absent from the index and unreadable in the worktree`);
    }
  }
  return contents;
}
