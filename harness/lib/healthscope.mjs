#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { argValue } from "./argvvalue.mjs";

class Refusal extends Error {
  constructor(line, code) {
    assert(typeof line === "string" && line.length > 0, `the refusal carries ${JSON.stringify(line)} as the line the operator reads, and the entry writes it verbatim — an empty one exits with a status and nothing said`);
    super(line);
    this.line = line;
    this.code = code;
    assert(Number.isInteger(code) && code > 0, `the refusal built from ${JSON.stringify(line)} carries the exit status ${JSON.stringify(code)}, and the entry hands that number to process.exit — a status that is not a positive integer is the crash the refusal exists to avoid`);
  }
}

const USAGE = "usage: node healthscope.mjs --json FILE --pair RENDERED=CANON [--pair ...] --stamp TEXT --basis TEXT --scoping FILE [--root DIR]";

function usage() {
  assert(USAGE.includes("--json"), `usage printed ${JSON.stringify(USAGE)}, and it names the one argument the script cannot run without — a usage line that omits it sends the reader to a script that answers the same refusal again`);
  assert(USAGE.includes("--scoping"), `usage printed ${JSON.stringify(USAGE)}, and it names the file this tool exists to write — a usage line that omits it leaves the reader with a report and no scoping output`);
  throw new Refusal(`${USAGE}\n`, 2);
}

try {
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
      throw new Refusal(`--pair needs RENDERED=CANON, got: ${p}\n`, 2);
    }
    mirrorOf.set(p.slice(0, eq), p.slice(eq + 1));
  }

  function unusable(why) {
    assert(why?.length > 0, `unusable reported ${JSON.stringify(why)} as the reason the health JSON cannot be scoped, and it is interpolated into that line — an empty reason leaves the reader with a refusal and no way to tell which of the four shapes failed`);
    assert(!why.includes("\n"), `unusable reported ${JSON.stringify(why)}, and it goes to stderr as one line — a reason carrying a newline puts the rest of the sentence on a line that names no tool, and a reader of the log cannot tell where the refusal ends`);
    throw new Refusal(`the health JSON is unusable for scoping — ${why}\n`, 3);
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
  const isVendored = (p) => {
    assert(typeof p === "string", `isVendored was asked about ${JSON.stringify(p)}, and it compares that value against the vendored prefix — anything else falls through to authored and a file this repo does not author is counted in the progress metric`);
    assert(VENDORED_PREFIX.endsWith("/"), `isVendored treats everything under ${JSON.stringify(VENDORED_PREFIX)} as vendored, and a prefix that does not end in a separator also matches sibling directories sharing its name — code the repo authors would drop out of the authored scope`);
    return p === VENDORED_PREFIX || p.startsWith(VENDORED_PREFIX);
  };

  const scopes = {
    authored: { label: "authored", files: [], findings: { critical: 0, high: 0 } },
    vendored: { label: "vendored", files: [], findings: { critical: 0, high: 0 } },
    mirror: { label: "rendered mirrors", files: [], findings: { critical: 0, high: 0 } },
  };

  function classify(p) {
    assert(typeof p === "string", `classify decided the scope of ${JSON.stringify(p)}, and a mirror lookup and a prefix test both run against that value — anything else lands in authored by default`);
    const scope = mirrorOf.has(p) ? "mirror" : isVendored(p) ? "vendored" : "authored";
    assert(Object.hasOwn(scopes, scope), `classify put ${JSON.stringify(p)} in the ${JSON.stringify(scope)} scope, and its files are pushed into that scope's list — a name no scope holds throws inside the loop that scores the report rather than reporting a bad path`);
    return scope;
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
    assert(x !== null && x !== undefined, `fmt formatted ${JSON.stringify(x)} as a health score, and Number of an absent value is NaN — the scope's average then reads NaN for every file in it`);
    assert(Number.isFinite(Number(x)), `fmt formatted ${JSON.stringify(x)} as a health score, and the report prints it to two decimals — a score that is not finite reads as NaN in the headline of the scope it belongs to`);
    return Number(x).toFixed(2);
  }

  function scopeBlock(scope, title) {
    assert(Array.isArray(scope?.files), `scopeBlock rendered ${JSON.stringify(title)} from ${JSON.stringify(scope?.files)}, and it counts and sums that list — anything else throws inside the report rather than printing a scope`);
    assert(title?.length > 0, `scopeBlock rendered a section headed ${JSON.stringify(title)}, and the heading is the only thing telling the reader which scope the numbers below belong to — an empty title leaves a section the reader cannot place`);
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
  scopes.vendored.blurb = "code vendored under `vito/front-end/` (pinned by digest, not improved in place)";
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
    assert(path?.length > 0, `commitCount counted the commits that touched ${JSON.stringify(path)} over 90 days, and git takes that path as its last argument — an empty path counts every commit in the tree and reports the whole repository's churn against one file`);
    let count = null;
    try {
      const r = execFileSync("git", ["rev-list", "--count", "--since=90 days", "HEAD", "--", path], {
        cwd: ROOT,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
      const n = parseInt(r.trim(), 10);
      if (Number.isFinite(n)) count = n;
    } catch {
      count = null;
    }
    assert(count === null || count >= 0, `commitCount counted ${JSON.stringify(count)} commits touching ${JSON.stringify(path)} over 90 days, and the churn note prints that number — a negative count is not a history and reads as a file that moved backwards`);
    return count;
  }

  const churnPaths = [...new Set(report.findings.filter((f) => f && f.biomarker_type === "churn_risk" && typeof f.file_path === "string").map((f) => f.file_path))];
  const churnNotes = churnPaths
    .map((p) => ({ path: p, commits: commitCount(p) }))
    .filter(({ commits }) => commits !== null && commits <= 2);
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
} catch (e) {
  if (!(e instanceof Refusal)) throw e;
  process.stderr.write(`healthscope: ${e.line}`);
  process.exit(e.code);
}

