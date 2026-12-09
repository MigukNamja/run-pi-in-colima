#!/usr/bin/env node
import { readdirSync, readFileSync, writeFileSync, existsSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { captureGaps, entryAbs, sourceText, unattributed } from "./capturedefect.mjs";

const DUMP_ALIAS = "/home/agent/workspace";

function argValue(args, flag) {
  const i = args.indexOf(flag);
  if (i < 0 || i + 1 >= args.length) return null;
  return args[i + 1];
}

const V8_DIR = argValue(process.argv.slice(2), "--v8"), OUT_DIR = argValue(process.argv.slice(2), "--out");
const ROOT = resolve(argValue(process.argv.slice(2), "--root") || resolve(import.meta.dirname, "..", ".."));
const MIN_FILES = Number.parseInt(argValue(process.argv.slice(2), "--min-files") ?? "0", 10);
if (!V8_DIR || !OUT_DIR || !existsSync(V8_DIR) || !Number.isInteger(MIN_FILES) || MIN_FILES < 0) {
  process.stderr.write("usage: node v8tolcov.mjs --v8 DIR --out DIR [--root DIR] [--min-files N]\n");
  process.exit(2);
}

const MEASURED_EXT = ".mjs";
const EXCLUDED_SEGMENTS = new Set(["node_modules", "test", "harness", "fixtures", "dist", "coverage"]);
const EXCLUDED_PREFIXES = ["guards/", "payload/"];
const MEASURED_SKIP_DIRS = new Set(["node_modules", "test", "front-end", "coverage"]);

function excludedRel(rel) {
  if (EXCLUDED_PREFIXES.some((p) => rel === p || rel.startsWith(p))) return true;
  const segs = rel.split("/");
  if (segs.some((s) => EXCLUDED_SEGMENTS.has(s))) return true;
  return false;
}

function listMeasured(dir) {
  const files = [], dirs = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const name = e.name;
    if (name.startsWith(".")) continue;
    const p = join(dir, name);
    if (e.isDirectory() && !MEASURED_SKIP_DIRS.has(name)) dirs.push(p);
    else if (e.isFile() && name.endsWith(MEASURED_EXT)) files.push(p);
  }
  return { files, dirs };
}

function walkMeasuredFiles(root, out) {
  const stack = [root];
  while (stack.length > 0) {
    const { files, dirs } = listMeasured(stack.pop());
    out.push(...files);
    stack.push(...dirs.reverse());
  }
}

function remapCandidates() {
  const out = [];
  for (const top of ["afk-run/src", "credential-proxy/src", "herdr/src", "tui-run/src", "vmguard/src", "comment-gate/src", "bin/lib"]) {
    const abs = resolve(ROOT, top);
    if (existsSync(abs)) walkMeasuredFiles(abs, out);
  }
  return out;
}

const candidates = remapCandidates();
const byHash = new Map(), byBasename = new Map(), basenameCollisions = new Set();
candidates
  .map((p) => ({ p, rel: relative(ROOT, p).split(sep).join("/") }))
  .filter(({ rel }) => !excludedRel(rel))
  .map(({ p, rel }) => ({ p, rel, hash: createHash("sha256").update(readFileSync(p)).digest("hex") }))
  .forEach(({ p, rel, hash }) => {
    if (!byHash.has(hash)) byHash.set(hash, rel);
    const base = basename(p);
    if (byBasename.has(base)) basenameCollisions.add(base);
    else byBasename.set(base, rel);
  });

function remapTracked(absPath) {
  const rel = relative(ROOT, absPath).split(sep).join("/");
  if (excludedRel(rel)) return null;
  if (!rel.startsWith(".sandcastle/")) return { rel, twin: false };
  const base = basename(absPath);
  const twin = byBasename.get(base);
  if (twin && !basenameCollisions.has(base)) return { rel: twin, twin: true };
  return null;
}

function remapExternal(absPath) {
  let hash = null;
  try {
    if (statSync(absPath).isFile()) hash = createHash("sha256").update(readFileSync(absPath)).digest("hex");
  } catch {
    hash = null;
  }
  if (hash && byHash.has(hash)) return { rel: byHash.get(hash), twin: true };
  const base = basename(absPath);
  if (base.endsWith(MEASURED_EXT) && byBasename.has(base) && !basenameCollisions.has(base)) return { rel: byBasename.get(base), twin: true };
  return null;
}

function remap(absPath) {
  if (!absPath.startsWith(ROOT + sep) && absPath.startsWith(DUMP_ALIAS + sep)) absPath = join(ROOT, absPath.slice(DUMP_ALIAS.length));
  if (absPath.startsWith(ROOT + sep)) return remapTracked(absPath);
  return remapExternal(absPath);
}

function lineStarts(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  return starts;
}

function lineOf(starts, offset) {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

function markSegmentLines(starts, hit, found, segStart, segEnd, count) {
  const l1 = lineOf(starts, segStart);
  const l2 = lineOf(starts, segEnd - 1);
  for (let l = l1; l <= l2; l++) {
    found[l] = true;
    if (count > 0) hit[l] = true;
  }
}

function consumeStack(valid, idx, stack, segStart) {
  while (idx < valid.length && valid[idx].s <= segStart) {
    stack.push(valid[idx]);
    idx++;
  }
  while (stack.length && stack[stack.length - 1].e <= segStart) stack.pop();
  return idx;
}

function segmentHits(starts, valid) {
  const total = starts.length;
  const hit = new Array(total + 1).fill(false);
  const found = new Array(total + 1).fill(false);
  let idx = 0;
  const stack = [];
  const bounds = [...new Set(valid.flatMap((r) => [r.s, r.e]))].sort((a, b) => a - b);
  for (let bi = 0; bi < bounds.length - 1; bi++) {
    const segStart = bounds[bi];
    const segEnd = bounds[bi + 1];
    idx = consumeStack(valid, idx, stack, segStart);
    if (!stack.length) continue;
    const inner = stack.reduce((a, b) => (b.s >= a.s ? b : a));
    if (inner.e < segEnd) continue;
    markSegmentLines(starts, hit, found, segStart, segEnd, inner.c);
  }
  return { hit, found };
}

function lineHits(text, ranges) {
  const starts = lineStarts(text);
  const valid = ranges
    .filter((r) => r.endOffset > r.startOffset)
    .map((r) => ({ s: r.startOffset, e: r.endOffset, c: r.count }))
    .sort((a, b) => a.s - b.s || b.e - a.e);
  const { hit, found } = segmentHits(starts, valid);
  const total = text.length > 0 && text.endsWith("\n") ? starts.length - 1 : starts.length;
  return { hit, found, total };
}

const noSource = [];
const zeroRows = [];
let dropped = 0;

function entryWork(payload) {
  return (payload.result || [])
    .map((entry) => ({ abs: entryAbs(entry), entry }))
    .filter(({ abs }) => abs !== null && abs.endsWith(MEASURED_EXT))
    .map(({ abs, entry }) => {
      const mapped = remap(abs);
      if (mapped) return { rel: mapped.rel, ranges: entry.functions.flatMap((fn) => fn.ranges || []) };
      if (unattributed(abs, EXCLUDED_SEGMENTS)) dropped++;
      return null;
    })
    .filter(Boolean);
}

const payloads = readdirSync(V8_DIR)
  .filter((n) => n.endsWith(".json"))
  .sort()
  .map((f) => {
    try {
      return JSON.parse(readFileSync(join(V8_DIR, f), "utf8"));
    } catch {
      return null;
    }
  });
const pending = payloads.filter(Boolean).flatMap(entryWork);

const texts = new Map([...new Set(pending.map((w) => w.rel))].map((rel) => [rel, sourceText(ROOT, rel)]));

function mergeHits(rec, hit, found, total) {
  if (!rec.hit) { rec.hit = hit; rec.found = found; rec.total = total; return; }
  rec.total = Math.min(rec.total, total);
  for (let l = 1; l <= total && l < hit.length; l++) {
    if (hit[l]) rec.hit[l] = true;
    if (found[l]) rec.found[l] = true;
  }
}

const files = new Map();
for (const { rel, ranges } of pending) {
  const text = texts.get(rel);
  if (text === null) {
    noSource.push(rel);
    dropped++;
    continue;
  }
  if (!files.has(rel)) files.set(rel, { text, hit: null, found: null });
  const rec = files.get(rel);
  const { hit, found, total } = lineHits(text, ranges);
  mergeHits(rec, hit, found, total);
}

const rels = [...files.keys()].sort();
let lcov = "";
let grandHit = 0;
let grandFound = 0;
const rows = [];
for (const rel of rels) {
  const rec = files.get(rel);
  const da = [];
  let lf = 0;
  let lh = 0;
  for (let l = 1; l <= rec.total; l++) {
    if (!rec.found[l]) continue;
    lf++;
    const h = rec.hit[l] ? 1 : 0;
    if (h) lh++;
    da.push(`DA:${l},${h}`);
  }
  if (lf === 0) { zeroRows.push(rel); continue; }
  grandHit += lh;
  grandFound += lf;
  rows.push({ rel, lh, lf, pct: (100 * lh) / lf });
  lcov += `TN:js\nSF:${rel}\n${da.join("\n")}\nLF:${lf}\nLH:${lh}\nend_of_record\n`;
}
lcov += `LF:${grandFound}\nLH:${grandHit}\nend_of_record\n`;
const defect = captureGaps({ root: ROOT, files, rows: rows.map((r) => r.rel), noSource, zeroRows, excluded: excludedRel, ext: MEASURED_EXT });
if (defect) process.exit(defect);

if (rels.length < MIN_FILES) {
  process.stderr.write(`degenerate capture: ${rels.length} measured file(s) < floor ${MIN_FILES} — the suite run cannot have been captured (the dump path never reached the suite); refusing, nothing recorded\n`);
  process.exit(3);
}

writeFileSync(join(OUT_DIR, "js-lcov.info"), lcov);

const W = 46;
const lines = [];
lines.push("v8 coverage — measured JavaScript (.mjs) line coverage over the suite run");
lines.push("child processes and temp-dir copies attribute back to their tracked source");
lines.push("(content hash; basename fallback when the copy is already deleted); .ts/.mts");
lines.push("payload is not measurable here (tsx transpiles before V8 sees it).");
lines.push(`unattributed scripts dropped: ${dropped}`);
lines.push("");
lines.push(`${"file".padEnd(W)} ${"hit/found".padStart(13)} ${"pct".padStart(8)}`);
for (const r of rows) {
  lines.push(`${r.rel.padEnd(W).slice(0, W)} ${`${r.lh}/${r.lf}`.padStart(13)} ${r.pct.toFixed(1).padStart(7)}%`);
}
const tp = grandFound ? (100 * grandHit) / grandFound : 0;
lines.push(`${"TOTAL".padEnd(W)} ${`${grandHit}/${grandFound}`.padStart(13)} ${tp.toFixed(1).padStart(7)}%`);
writeFileSync(join(OUT_DIR, "js-summary.txt"), lines.join("\n") + "\n");

process.stdout.write(`${rels.length} files, ${grandHit}/${grandFound} lines, ${tp.toFixed(1)}% — js-lcov.info, js-summary.txt\n`);
