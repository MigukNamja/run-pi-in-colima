/**
 * git.mjs — the comment gate's git plumbing: process execution, repo root,
 * name-status diff parsing (with C-quoted path decoding, #297), and the
 * added-line range predicate. The -U0 range collection and the content reads
 * (`check --staged` and `check --base` are their only consumers; whole-file
 * mode never spawns git beyond the root probe and `ls-files`) live in
 * git-diff.mjs. Both reads are snapshots: one `cat-file --batch` over every
 * requested path (#489) — from the index for `--staged`, with the per-path
 * worktree fallback preserved for paths the batch cannot resolve (unmerged
 * entries), the same trigger the per-path read used, and from a commit tree
 * for `--base`, which has no fallback: the paths the gate judges carry their
 * bytes in that tree, and a work tree read there would let an uncommitted
 * edit decide the verdict (#2065).
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

export function nocommentsGit(args, { input } = {}) {
  assert(Array.isArray(args), `git was spawned with ${JSON.stringify(args)}, not an argv list — every caller assembles a git argv list`);
  assert(args.every((a) => typeof a === "string"), `git was spawned with a non-string argv element — ${JSON.stringify(args)}; spawnSync execs the list as words`);
  const r = spawnSync("git", args, { input, maxBuffer: 256 * 1024 * 1024 });
  return { status: r.status, stdout: r.stdout, stderr: (r.stderr || "").toString() };
}

/**
 * The argv shape every gate diff is forced into (#2062). A diff whose shape
 * the caller does not control is a diff the gate cannot read, and an
 * unreadable diff used to answer "clean" — so the shape is pinned rather
 * than inherited. The -c pins must precede the subcommand and the shape
 * flags follow it; putting either after a `--` turns it into a pathspec and
 * empties the diff silently. What each defeats: diff.relative (no flag
 * reverses it, and it makes both sides' paths cwd-relative instead of
 * repo-root-relative, so the -U0 header and the -z record stop meeting on
 * one key), core.quotePath (the same, for a quoted name), colour and the
 * prefix pair (which rewrite the `+++ b/` the header parser reads), and the
 * textconv and inter-hunk-context pair — the first proven to empty a -U0
 * diff entirely, the second to merge -U0 hunks into a range that counts
 * unchanged lines as added.
 */
const QUOTED_PATH_RE = /^"((?:[^"\\]|\\.)*)"/;

export const DIFF_CONFIG_PINS = ["-c", "core.quotePath=false", "-c", "diff.relative=false"];
export const DIFF_SHAPE_PINS = ["--no-color", "--no-ext-diff", "--no-textconv", "--inter-hunk-context=0", "--src-prefix=a/", "--dst-prefix=b/"];

export function pinnedDiffArgs(diffArgs) {
  assert(Array.isArray(diffArgs) && diffArgs.length > 0, `the diff shape was pinned onto ${JSON.stringify(diffArgs)}, not an argv list — every caller assembles a git argv list`);
  assert(diffArgs[0] === "diff", `the diff shape was pinned onto a ${JSON.stringify(diffArgs[0])} subcommand; the -c pins configure only the subcommand they precede, so a non-diff argv takes neither pin`);
  return [...DIFF_CONFIG_PINS, ...diffArgs, ...DIFF_SHAPE_PINS];
}

export function repoRoot() {
  const r = nocommentsGit(["rev-parse", "--show-toplevel"]);
  if (r.status !== 0) throw new Error(`not a git repository: ${r.stderr.trim()}`);
  assert(Buffer.isBuffer(r.stdout), `rev-parse rode back ${typeof r.stdout}, not bytes — a spawn that exited 0 answers the toplevel on stdout`);
  const root = r.stdout.toString().trim();
  assert(root !== "", `rev-parse --show-toplevel answered an empty toplevel — every entry path and -C below resolves against it`);
  return root;
}

export function nameStatusPaths(diffArgs) {
  assert(Array.isArray(diffArgs) && diffArgs.length > 0, `the name-status diff was run as ${JSON.stringify(diffArgs)} — a diff call carries at least a subcommand`);
  assert(diffArgs.includes("--name-status") && diffArgs.includes("-z"), `the name-status diff was run as ${JSON.stringify(diffArgs)}, without the -z name-status flags — parseNameStatus splits NUL-separated records, and any other diff answers something else`);
  const r = nocommentsGit(pinnedDiffArgs(diffArgs));
  if (r.status !== 0) throw new Error(`git diff failed: ${r.stderr.trim()}`);
  return parseNameStatus(r.stdout.toString("utf8"));
}

export function parseNameStatus(out) {
  assert(typeof out === "string", `the name-status records were split from ${typeof out}, not text — the -z diff arrives as bytes the caller decoded`);
  assert(out === "" || out.endsWith("\0"), `a -z name-status is NUL-separated, so splitting on NUL costs no record; this one ends ${JSON.stringify(out.slice(-1))}`);
  const records = out.split("\0").filter((s) => s !== "");
  const outPaths = [];
  let idx = 0;
  while (idx < records.length) idx = nameStatusRecord(outPaths, records, idx);
  return outPaths.filter((e) => e.status !== "D" && e.dst);
}

function nameStatusRecord(outPaths, records, idx) {
  const status = records[idx];
  assert(typeof status === "string" && status !== "", `the record was classified by ${JSON.stringify(status)} — the -z split answers one status word per record`);
  assert(Array.isArray(records) && idx >= 0 && idx < records.length, `the record was read at ${idx} of the ${records.length} split records — every status word the caller reads sits inside the split`);
  const dstIdx = /^[RC]/.test(status) ? idx + 2 : idx + 1;
  assert(dstIdx < records.length, `the ${JSON.stringify(status)} record read its path at ${dstIdx} of the ${records.length} split records — every status word carries at least one path, so the -z stream ended short of it`);
  outPaths.push({ status, dst: records[dstIdx] });
  return dstIdx + 1;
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
  assert(typeof quoted === "string", `the C-quoted path arrived as ${typeof quoted}, not the header's inner text — the +++ decode hands it the path between the quotes`);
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
  assert(bytes.every((b) => b >= 0 && b <= 255), `the escape decoder produced the bytes ${JSON.stringify(bytes)}, one outside 0-255 — a quoted path decodes to raw bytes, and Buffer.from wraps a byte outside that range instead of failing`);
  return Buffer.from(bytes).toString("utf8");
}

export function decodeSidePath(text, prefix) {
  assert(typeof text === "string", `the header path arrived as ${typeof text}, not the text after its marker — the caller matches the marker and hands over what follows it`);
  assert(typeof prefix === "string", `the header path ${JSON.stringify(text)} was asked for the ${JSON.stringify(prefix)} side, and a side that is not a string strips nothing off every name`);
  const body = text.endsWith("\t") ? text.slice(0, -1) : text;
  const quoted = body.match(QUOTED_PATH_RE);
  assert(quoted !== null || !body.startsWith('"'), `the header path ${JSON.stringify(text)} opens a quote and never closes it, so there is no telling where the path ends and the next header begins`);
  const path = quoted === null ? body : unquoteCStyle(quoted[1]);
  return path.startsWith(prefix) ? path.slice(prefix.length) : null;
}

function pushCharBytes(bytes, quoted, k) {
  assert(Array.isArray(bytes), `the character was appended to ${typeof bytes}, not the byte list — unquoteCStyle collects the decoded path as bytes`);
  assert(Number.isInteger(k) && k >= 0 && k < quoted.length, `the character was read at ${k} of the ${quoted.length}-unit quoted path — unquoteCStyle steps the loop inside the text`);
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
  assert(k >= 0 && k < quoted.length, `the escape was read at ${k} of the ${quoted.length}-unit quoted path — unquoteCStyle routes a backslash here inside the text`);
  assert(quoted[k] === "\\", `the escape handler read ${JSON.stringify(quoted[k])}, not the backslash that routes an escape — unquoteCStyle decodes one escape at a backslash`);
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
  assert(start >= 0 && start < quoted.length, `the octal escape was read at ${start} of the ${quoted.length}-unit quoted path — decodeEscape routes it only at an octal digit`);
  let k = start;
  let oct = "";
  while (k < quoted.length && oct.length < 3 && /[0-7]/.test(quoted[k])) oct += quoted[k++];
  assert(oct.length > 0, `the octal escape at ${start} read no octal digits — parseInt would answer NaN where a byte is wanted`);
  bytes.push(parseInt(oct, 8) & 0xff);
  return k;
}

export function inRanges(ranges, line) {
  assert(Array.isArray(ranges), `the added ranges were tested as ${typeof ranges}, not a list — the -U0 diff answers a list of [start, end] pairs per path`);
  assert(Number.isInteger(line) && line >= 1, `the span was tested at line ${line} — every scanner numbers lines from 1`);
  return ranges.some(([a, b]) => line >= a && line <= b);
}
