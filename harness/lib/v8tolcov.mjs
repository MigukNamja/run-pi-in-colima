#!/usr/bin/env node
import assert from "node:assert/strict";
import { readdirSync, readFileSync, writeFileSync, existsSync, statSync, realpathSync } from "node:fs";
import { createHash } from "node:crypto";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { captureGaps, entryAbs, sourceText, unattributed } from "./capturedefect.mjs";
import { lineHits } from "./coveragelines.mjs";
import { argValue } from "./argvvalue.mjs";

const DUMP_ALIAS = "/home/agent/workspace";

const V8_DIR = argValue(process.argv.slice(2), "--v8"), OUT_DIR = argValue(process.argv.slice(2), "--out");
const ROOT = resolve(argValue(process.argv.slice(2), "--root") || resolve(import.meta.dirname, "..", ".."));
const ROOTS = [...new Set([ROOT, existsSync(ROOT) ? realpathSync(ROOT) : ROOT])];
const MIN_FILES = Number.parseInt(argValue(process.argv.slice(2), "--min-files") ?? "0", 10);
if (!V8_DIR || !OUT_DIR || !existsSync(V8_DIR) || !Number.isInteger(MIN_FILES) || MIN_FILES < 0) {
  process.stderr.write("usage: node v8tolcov.mjs --v8 DIR --out DIR [--root DIR] [--min-files N]\n");
  process.exit(2);
}

const MEASURED_EXT = ".mjs";
const EXCLUDED_SEGMENTS = new Set(["node_modules", "test", "harness", "fixtures", "dist", "coverage"]);
const EXCLUDED_PREFIXES = ["guards/", "payload/"];
const MEASURED_SKIP_DIRS = new Set(["node_modules", "test", "front-end", "coverage"]);

const excludedRel = (rel) => {
  assert(typeof rel === "string", `excludedRel decided whether ${JSON.stringify(rel)} sits inside the measured tree, and it splits that value on slashes and prefix-matches it — anything else is kept and the report carries a file that is not this repository's`);
  assert(EXCLUDED_PREFIXES.every((p) => p.endsWith("/")), `excludedRel treats everything under ${JSON.stringify(EXCLUDED_PREFIXES)} as outside the measured tree, and a prefix that does not end in a separator also excludes files whose name merely begins with it — measured code disappears from the report and its zero coverage is never reported`);
  if (EXCLUDED_PREFIXES.some((p) => rel === p || rel.startsWith(p))) return true;
  const segs = rel.split("/");
  if (segs.some((s) => EXCLUDED_SEGMENTS.has(s))) return true;
  return false;
};

function listMeasured(dir) {
  assert(dir?.length > 0, `listMeasured read the directory ${JSON.stringify(dir)} for measured sources, and an empty value reads the process working directory — the measured set then depends on where the tool was launched from`);
  const files = [], dirs = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const name = e.name;
    if (name.startsWith(".")) continue;
    const p = join(dir, name);
    if (e.isDirectory() && !MEASURED_SKIP_DIRS.has(name)) dirs.push(p);
    else if (e.isFile() && name.endsWith(MEASURED_EXT)) files.push(p);
  }
  const found = { files, dirs };
  assert(found.files.every((f) => f.endsWith(MEASURED_EXT)), `listMeasured collected ${JSON.stringify(found.files.length)} file(s) and ${JSON.stringify(found.dirs.length)} director(ies) under ${JSON.stringify(dir)}, and only ${JSON.stringify(MEASURED_EXT)} sources are measured — a differently named entry reaches the hash map and the report counts a file the tree does not measure`);
  return found;
}

function walkMeasuredFiles(root, out) {
  assert(root?.length > 0, `walkMeasuredFiles walked ${JSON.stringify(root)} for measured sources, and an empty value walks the process working directory and collects every source under the launch directory`);
  assert(Array.isArray(out), `walkMeasuredFiles collected into ${JSON.stringify(out)}, and it appends each directory's files to that list — anything else throws on the first entry and the caller reads an empty measured set rather than a bad accumulator`);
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
  assert(out.every((p) => p === ROOT || p.startsWith(ROOT + sep)), `remapCandidates collected ${JSON.stringify(out.length)} measured source(s) against the tree root ${JSON.stringify(ROOT)}, and every one of them is made relative to that root for the report's filename — an entry outside it cannot be made relative and lands in the report under a path no reader can open`);
  assert(out.every((p) => !p.includes(`${sep}node_modules${sep}`)), `remapCandidates collected ${JSON.stringify(out.length)} measured source(s), and dependency trees are skipped on the way down — a node_modules file in the set makes the report count installed packages as this repository's code and reports their coverage as a defect`);
  return out;
}

const candidates = remapCandidates();
const byHash = new Map(), byBasename = new Map(), basenameCollisions = new Set();
candidates
  .map((p) => ({ p, rel: relative(ROOT, p).split(sep).join("/") }))
  .filter(({ rel }) => !excludedRel(rel))
  .map(({ p, rel }) => ({ p, rel, hash: createHash("sha256").update(readFileSync(resolve(ROOT, p))).digest("hex") }))
  .forEach(({ p, rel, hash }) => {
    if (!byHash.has(hash)) byHash.set(hash, rel);
    const base = basename(p);
    if (byBasename.has(base)) basenameCollisions.add(base);
    else byBasename.set(base, rel);
  });

function remapTracked(absPath, rootBase = ROOT) {
  assert(absPath?.length > 0, `remapTracked matched ${JSON.stringify(absPath)} against the tree it was tracked from, and the relative path it derives is the report's filename — an empty value resolves to the tree root and the record is written against a directory`);
  const rel = relative(rootBase, absPath).split(sep).join("/");
  assert(typeof rel === "string", `remapTracked matched ${JSON.stringify(absPath)} against the tree root ${JSON.stringify(rootBase)} and derived ${JSON.stringify(rel)}, and that value is the lcov record's source name — anything else writes a record no reader can open`);
  if (excludedRel(rel)) return null;
  if (!rel.startsWith(".sandcastle/")) return { rel, twin: false };
  const base = basename(absPath);
  const twin = byBasename.get(base);
  if (twin && !basenameCollisions.has(base)) return { rel: twin, twin: true };
  return null;
}

function remapExternal(absPath) {
  assert(absPath?.length > 0, `remapExternal matched ${JSON.stringify(absPath)} against the hashes and basenames of the measured files, and it hashes that path and names it — an empty value hashes nothing and matches the first measured file whose basename is empty`);
  assert(absPath.startsWith(sep), `remapExternal was handed ${JSON.stringify(absPath)} as a file outside the tree, and it stats and reads that path — a relative value resolves against wherever the converter was launched and matches a file that is not the one the capture recorded`);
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
  assert(absPath?.length > 0, `remap decided where the coverage entry ${JSON.stringify(absPath)} belongs, and it rewrites the capture host's alias onto this tree's root — an empty value stays empty and the entry is reported against no file at all`);
  assert(ROOT.startsWith(sep), `remap resolved the tree root to ${JSON.stringify(ROOT)}, and it decides which side of the alias rewrite a coverage path falls on — a relative root matches neither branch and every entry is treated as external`);
  if (!absPath.startsWith(ROOT + sep) && absPath.startsWith(DUMP_ALIAS + sep)) absPath = join(ROOT, absPath.slice(DUMP_ALIAS.length));
  for (const base of ROOTS) if (absPath.startsWith(base + sep)) return remapTracked(absPath, base);
  return remapExternal(absPath);
}

const noSource = [];
const zeroRows = [];
let dropped = 0;

function entryWork(payload) {
  assert(payload !== null && typeof payload === "object", `entryWork read ${JSON.stringify(payload?.result?.length)} coverage result(s) out of a dump payload, and it walks that list for the entries this tree measured — anything else throws on the first payload and the whole dump is dropped`);
  const work = (payload.result || [])
    .map((entry) => ({ abs: entryAbs(entry), entry }))
    .filter(({ abs }) => abs !== null && abs.endsWith(MEASURED_EXT))
    .map(({ abs, entry }) => {
      const mapped = remap(abs);
      if (mapped) return { rel: mapped.rel, ranges: entry.functions.flatMap((fn) => fn.ranges || []) };
      if (unattributed(abs, EXCLUDED_SEGMENTS)) dropped++;
      return null;
    })
    .filter(Boolean);
  assert(work.every((w) => typeof w.rel === "string" && Array.isArray(w.ranges)), `entryWork kept ${JSON.stringify(work.length)} measured entr(ies) out of ${JSON.stringify(payload.result?.length)} in the dump, and each one is keyed by its tree-relative name with the ranges that ran in it — a work item of another shape reports coverage against a file the tree does not hold`);
  return work;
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
  assert(Array.isArray(hit) && Array.isArray(found), `mergeHits folded ${JSON.stringify(hit?.length)} line slot(s) of hits and ${JSON.stringify(found?.length)} of found lines into one record, and it reads both by line number — anything else throws while two dumps of the same file are being combined`);
  assert(Number.isInteger(total) && total >= 0, `mergeHits folded the record down to ${JSON.stringify(total)} line(s), and it walks that many slots of the incoming arrays — a negative or fractional total stops the fold before the later dump's hits land`);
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
