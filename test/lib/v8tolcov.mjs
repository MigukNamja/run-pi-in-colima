#!/usr/bin/env node
import { readdirSync, readFileSync, writeFileSync, existsSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

function usage() {
  process.stderr.write("usage: node v8tolcov.mjs --v8 DIR --out DIR [--root DIR]\n");
  process.exit(2);
}

function argValue(args, flag) {
  const i = args.indexOf(flag);
  if (i < 0 || i + 1 >= args.length) return null;
  return args[i + 1];
}

const V8_DIR = argValue(process.argv.slice(2), "--v8");
const OUT_DIR = argValue(process.argv.slice(2), "--out");
const ROOT = resolve(argValue(process.argv.slice(2), "--root") || resolve(import.meta.dirname, "..", ".."));
if (!V8_DIR || !OUT_DIR || !existsSync(V8_DIR)) usage();

const MEASURED_EXT = ".mjs";
const EXCLUDED_SEGMENTS = new Set(["node_modules", "test", "fixtures", "dist", "coverage"]);
const EXCLUDED_PREFIXES = ["vito/front-end/"];

function excludedRel(rel) {
  if (EXCLUDED_PREFIXES.some((p) => rel === p || rel.startsWith(p))) return true;
  const segs = rel.split("/");
  if (segs.some((s) => EXCLUDED_SEGMENTS.has(s))) return true;
  return false;
}

function remapCandidates() {
  const out = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith(".")) continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name === "node_modules" || e.name === "test" || e.name === "front-end" || e.name === "coverage") continue;
        walk(p);
      } else if (e.isFile() && e.name.endsWith(MEASURED_EXT)) {
        out.push(p);
      }
    }
  };
  for (const top of ["afk-run/src", "credential-proxy/src", "herdr/src", "tui-run/src", "vmguard/src", "vito/orchestrator", "comment-gate/src", "bin/lib"]) {
    const abs = resolve(ROOT, top);
    if (existsSync(abs)) walk(abs);
  }
  return out;
}

const candidates = remapCandidates();
const byHash = new Map();
const byBasename = new Map();
const basenameCollisions = new Set();
for (const p of candidates) {
  const rel = relative(ROOT, p).split(sep).join("/");
  if (excludedRel(rel)) continue;
  const hash = createHash("sha256").update(readFileSync(p)).digest("hex");
  if (!byHash.has(hash)) byHash.set(hash, rel);
  const base = basename(p);
  if (byBasename.has(base)) basenameCollisions.add(base);
  else byBasename.set(base, rel);
}

function remap(absPath) {
  if (absPath.startsWith(ROOT + sep)) {
    const rel = relative(ROOT, absPath).split(sep).join("/");
    if (excludedRel(rel)) return null;
    if (rel.startsWith(".sandcastle/")) {
      const twin = byBasename.get(basename(absPath));
      if (twin && !basenameCollisions.has(basename(absPath))) return { rel: twin, twin: true };
      return null;
    }
    return { rel, twin: false };
  }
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

function lineHits(text, ranges) {
  const starts = lineStarts(text);
  const total = starts.length;
  const valid = ranges
    .filter((r) => r.endOffset > r.startOffset)
    .map((r) => ({ s: r.startOffset, e: r.endOffset, c: r.count }))
    .sort((a, b) => a.s - b.s || b.e - a.e);
  const hit = new Array(total + 1).fill(false);
  const found = new Array(total + 1).fill(false);
  let idx = 0;
  const stack = [];
  const bounds = [...new Set(valid.flatMap((r) => [r.s, r.e]))].sort((a, b) => a - b);
  for (let bi = 0; bi < bounds.length - 1; bi++) {
    const segStart = bounds[bi];
    const segEnd = bounds[bi + 1];
    while (idx < valid.length && valid[idx].s <= segStart) {
      stack.push(valid[idx]);
      idx++;
    }
    while (stack.length && stack[stack.length - 1].e <= segStart) stack.pop();
    if (!stack.length) continue;
    const inner = stack.reduce((a, b) => (b.s >= a.s ? b : a));
    if (inner.e < segEnd) continue;
    const l1 = lineOf(starts, segStart);
    const l2 = lineOf(starts, segEnd - 1);
    for (let l = l1; l <= l2; l++) {
      found[l] = true;
      if (inner.c > 0) hit[l] = true;
    }
  }
  return { hit, found, total };
}

const files = new Map();
let dropped = 0;

for (const f of readdirSync(V8_DIR).filter((n) => n.endsWith(".json")).sort()) {
  let payload;
  try {
    payload = JSON.parse(readFileSync(join(V8_DIR, f), "utf8"));
  } catch {
    continue;
  }
  for (const entry of payload.result || []) {
    if (!entry.url || !entry.url.startsWith("file://")) continue;
    let abs;
    try {
      abs = fileURLToPath(entry.url);
    } catch {
      continue;
    }
    if (!abs.endsWith(MEASURED_EXT)) continue;
    const mapped = remap(abs);
    if (!mapped) {
      const segs = abs.split(sep);
      if (!segs.some((s) => EXCLUDED_SEGMENTS.has(s)) && !abs.includes(`${sep}node_modules${sep}`)) dropped++;
      continue;
    }
    const sourcePath = resolve(ROOT, mapped.rel);
    let text;
    try {
      text = readFileSync(sourcePath, "utf8");
    } catch {
      dropped++;
      continue;
    }
    const key = mapped.rel;
    if (!files.has(key)) files.set(key, { text, hit: null, found: null });
    const rec = files.get(key);
    const { hit, found, total } = lineHits(text, entry.functions.flatMap((fn) => fn.ranges || []));
    if (!rec.hit) {
      rec.hit = hit;
      rec.found = found;
      rec.total = total;
    } else {
      for (let l = 1; l <= total && l < hit.length; l++) {
        if (hit[l]) rec.hit[l] = true;
        if (found[l]) rec.found[l] = true;
      }
    }
  }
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
  for (let l = 1; l < rec.found.length; l++) {
    if (!rec.found[l]) continue;
    lf++;
    const h = rec.hit[l] ? 1 : 0;
    if (h) lh++;
    da.push(`DA:${l},${h}`);
  }
  if (lf === 0) continue;
  grandHit += lh;
  grandFound += lf;
  rows.push({ rel, lh, lf, pct: (100 * lh) / lf });
  lcov += `TN:js\nSF:${rel}\n${da.join("\n")}\nLF:${lf}\nLH:${lh}\nend_of_record\n`;
}
lcov += `LF:${grandFound}\nLH:${grandHit}\nend_of_record\n`;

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
