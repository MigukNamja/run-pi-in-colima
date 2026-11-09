#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

function usage() {
  process.stderr.write("usage: node healthscope.mjs --json FILE --pair RENDERED=CANON [--pair ...] --stamp TEXT --basis TEXT --scoping FILE [--root DIR]\n");
  process.exit(2);
}

function argValue(args, flag) {
  const i = args.indexOf(flag);
  if (i < 0 || i + 1 >= args.length) return null;
  return args[i + 1];
}

const argv = process.argv.slice(2);
const JSON_PATH = argValue(argv, "--json");
const STAMP = argValue(argv, "--stamp") || "";
const BASIS = argValue(argv, "--basis") || "";
const SCOPING_OUT = argValue(argv, "--scoping");
const ROOT = resolve(argValue(argv, "--root") || process.cwd());
const PAIRS = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === "--pair") {
    if (i + 1 >= argv.length) usage();
    PAIRS.push(argv[++i]);
  }
}
if (!JSON_PATH) usage();

const mirrorOf = new Map();
for (const p of PAIRS) {
  const eq = p.indexOf("=");
  if (eq <= 0) {
    process.stderr.write(`healthscope: --pair needs RENDERED=CANON, got: ${p}\n`);
    process.exit(2);
  }
  mirrorOf.set(p.slice(0, eq), p.slice(eq + 1));
}

function unusable(why) {
  process.stderr.write(`healthscope: the health JSON is unusable for scoping — ${why}\n`);
  process.exit(3);
}

let report;
try {
  report = JSON.parse(readFileSync(JSON_PATH, "utf8"));
} catch (e) {
  unusable(`not parseable JSON (${e.message})`);
}
if (!report || typeof report !== "object") unusable("no object");
if (!report.kpis || typeof report.kpis !== "object") unusable("kpis missing");
if (!Array.isArray(report.metrics)) unusable("metrics missing");
if (!Array.isArray(report.findings)) unusable("findings missing");

const VENDORED_PREFIX = "vito/front-end/";
const isVendored = (p) => p === VENDORED_PREFIX || p.startsWith(VENDORED_PREFIX);

const scopes = {
  authored: { label: "authored", files: [], findings: { critical: 0, high: 0 } },
  vendored: { label: "vendored", files: [], findings: { critical: 0, high: 0 } },
  mirror: { label: "rendered mirrors", files: [], findings: { critical: 0, high: 0 } },
};

function classify(p) {
  if (mirrorOf.has(p)) return "mirror";
  if (isVendored(p)) return "vendored";
  return "authored";
}

for (const m of report.metrics) {
  if (!m || typeof m.file_path !== "string") unusable("a metrics entry without file_path");
  const score = typeof m.score === "number" ? m.score : Number(m.score);
  if (!Number.isFinite(score)) unusable(`no numeric score for ${m.file_path}`);
  scopes[classify(m.file_path)].files.push({ path: m.file_path, score });
}

for (const f of report.findings) {
  if (!f || typeof f.file_path !== "string") continue;
  const s = scopes[classify(f.file_path)];
  if (f.severity === "critical") s.findings.critical += 1;
  if (f.severity === "high") s.findings.high += 1;
}

function fmt(x) {
  return Number(x).toFixed(2);
}

function scopeBlock(scope, title) {
  const lines = [`## ${title} — ${scope.files.length} file${scope.files.length === 1 ? "" : "s"}, ${scope.blurb}`];
  if (scope.files.length === 0) {
    lines.push("", "- **files**: 0", "- **average_health**: —", "- **hotspot_health**: —", "- **critical**: 0 · **high**: 0");
    return lines;
  }
  const total = scope.files.reduce((a, f) => a + f.score, 0);
  let worst = scope.files[0];
  for (const f of scope.files) if (f.score < worst.score) worst = f;
  lines.push(
    "",
    `- **files**: ${scope.files.length}`,
    `- **average_health**: ${fmt(total / scope.files.length)}`,
    `- **hotspot_health**: ${fmt(worst.score)} (\`${worst.path}\`)`,
    `- **critical**: ${scope.findings.critical} · **high**: ${scope.findings.high}`,
  );
  return lines;
}

const out = [];
out.push(`# Code health — ${STAMP}`, "");
out.push(`coverage basis: ${BASIS}`, "");
out.push("scoping: the headline below counts every analysed file, so it moves when vendored or rendered code lands — the three scopes separate what this repo authors from what it vendors and what it ships twice", "");

out.push("## Whole tree — every analysed file (today's headline meaning, not a progress metric for the code this repo authors)", "");
for (const [k, v] of Object.entries(report.kpis)) {
  out.push(`- **${k}**: ${typeof v === "number" ? String(v) : typeof v === "string" ? v : JSON.stringify(v)}`);
}
out.push("");

scopes.authored.blurb = "code this repo writes and improves — the progress metric";
scopes.vendored.blurb = "code vendored under `vito/front-end/` (ADR-0037: pinned by digest, not improved in place)";
scopes.mirror.blurb = "`.sandcastle/` copies collapsed to their canonical sources, so shipped code is not counted twice";

for (const [key, title] of [
  ["authored", "Authored"],
  ["vendored", "Vendored"],
  ["mirror", "Rendered mirrors"],
]) {
  out.push(...scopeBlock(scopes[key], title), "");
}

if (scopes.mirror.files.length > 0) {
  out.push("Mirrored pairs (each copy is scored once, under its canonical source):", "");
  for (const f of scopes.mirror.files) {
    out.push(`- \`${f.path}\` ← \`${mirrorOf.get(f.path)}\``);
  }
  out.push("");
}

function commitCount(path) {
  try {
    const r = execFileSync("git", ["rev-list", "--count", "--since=90 days", "HEAD", "--", path], {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const n = parseInt(r.trim(), 10);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

const churnPaths = [...new Set(report.findings.filter((f) => f && f.biomarker_type === "churn_risk" && typeof f.file_path === "string").map((f) => f.file_path))];
const churnNotes = [];
for (const p of churnPaths) {
  const n = commitCount(p);
  if (n !== null && n <= 2) churnNotes.push({ path: p, commits: n });
}
if (churnNotes.length > 0) {
  const parts = churnNotes.map((c) => `\`${c.path}\` (${c.commits} commit${c.commits === 1 ? "" : "s"} in 90 days)`);
  out.push(`churn ranking: ${parts.join(", ")} — at these paths the churn marker measures a move or a split, not iterative work; discount it when reading the rankings.`, "");
}

const sum = scopes.authored.files.length + scopes.vendored.files.length + scopes.mirror.files.length;
const fileCount = typeof report.kpis.file_count === "number" ? report.kpis.file_count : null;
let reconciliation = `reconciliation: authored ${scopes.authored.files.length} + vendored ${scopes.vendored.files.length} + rendered mirrors ${scopes.mirror.files.length} = ${sum} analysed files`;
if (fileCount !== null && sum !== fileCount) {
  reconciliation += ` (headline file_count: ${fileCount} — does not reconcile)`;
}
out.push(reconciliation, "");

out.push(`## Findings`, "");
for (const f of report.findings) {
  if (!f) continue;
  const fn = typeof f.function_name === "string" && f.function_name.length > 0 ? f.function_name : "";
  const reason = typeof f.reason === "string" ? f.reason.trim() : "";
  const impact = Number.isFinite(Number(f.health_impact)) ? `(impact -${Math.abs(Number(f.health_impact)).toFixed(2)})` : "";
  out.push([`- [${f.severity}]`, f.file_path ? `\`${f.file_path}\`` : "", fn, reason ? "-" : "", reason, impact].filter((s) => s !== "").join(" "));
}
out.push("");

const scopingLine =
  `scoping: ${scopes.authored.files.length} authored · ${scopes.vendored.files.length} vendored (vito/front-end/) · ` +
  `${scopes.mirror.files.length} rendered mirrors — ${scopes.authored.files.length}+${scopes.vendored.files.length}+${scopes.mirror.files.length} = ${sum} analysed files; ` +
  `the whole-tree headline keeps today's meaning, the authored scope is the progress view`;
if (SCOPING_OUT) writeFileSync(SCOPING_OUT, scopingLine + "\n");

process.stdout.write(out.join("\n"));
