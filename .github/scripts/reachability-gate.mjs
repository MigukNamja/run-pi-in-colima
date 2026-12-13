#!/usr/bin/env node
/**
 * reachability-gate.mjs — which complex changed functions no test reaches,
 * and what the tool's claim rests on (gates.md row "reachability", #646).
 *
 * The health ratchet (`repowise health check`) judges code shape only: its
 * change comparison never carries an `untested_complexity` finding, because
 * an estimate never makes a finding introduced or worsened and the git-only
 * comparison has no coverage input at all. This step runs that comparison
 * anyway — cheaply, to record what the installed tool answers — and then
 * reads the working-tree analysis, the only surface where the biomarker
 * exists, for the touched files alone. It is a snapshot: no base comparison
 * is available for test reachability, and the output says so.
 *
 * Judged set: the files `git diff --name-only BASE...HEAD`, the worktree diff
 * against HEAD and `git ls-files --others --exclude-standard` name, kept when
 * authored production code — `.mjs` or `.sh`, never a `test/` or `fixtures/`
 * path segment, never `.test.mjs`, never `vito/front-end/` or `.sandcastle/`.
 *
 * Every finding carries one basis word, and only one of them may ever
 * support a refusal:
 *   measured                                   — a coverage capture's line
 *                                                sets measured the function's
 *                                                lines uncovered
 *   estimated — pairing-based reach            — the finding's tier says a
 *                                                test calls it or the pairing
 *                                                graph reaches it
 *   unverified — capture provenance not
 *   established                                — no capture measured it and
 *                                                no pairing reaches it: the
 *                                                unreached claim rests on
 *                                                nothing
 *
 * Advisory: findings never fail this step. A refusal on a measured finding
 * stays a human act. The step fails closed only when the analysis could not
 * complete or its output could not be read.
 *
 * Interface (verify-local's step `reachability` is the only caller):
 *   node .github/scripts/reachability-gate.mjs --base <ref> --repowise <bin>
 *   exit 0 — complete validated analysis (snapshot, advisory)
 *   exit 1 — git failed, the analysis failed, or its output was unreadable
 *   exit 3 never comes from here — verify-local returns it when repowise is
 *   absent, before this script runs
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

const SPAWN_MAX_BUFFER = 256 * 1024 * 1024;
const MEASURED = "measured";
const ESTIMATED = "estimated — pairing-based reach";
const UNVERIFIED = "unverified — capture provenance not established";

function parseArgs(argv) {
  assert(Array.isArray(argv), `parseArgs reads ${typeof argv} flag by flag, and its only caller hands it process.argv.slice(2)`);
  const args = { base: "origin/main", repowise: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--base") {
      args.base = argv[++i];
      if (!args.base) return null;
    } else if (a === "--repowise") {
      args.repowise = argv[++i];
      if (!args.repowise) return null;
    } else {
      return null;
    }
  }
  assert(typeof args.base === "string" && args.base.length > 0, `the returned options name the ref the diff is taken against (${JSON.stringify(args.base)}), and an empty one asks git for a range no commit names and reads as no touched file at all`);
  return args.repowise ? args : null;
}

function runTool(bin, args) {
  assert(typeof bin === "string" && bin.length > 0, `runTool spawns ${JSON.stringify(bin)}, and a command that is not text starts nothing: every read then answers with a spawn error the caller reads as a failed read`);
  assert(Array.isArray(args) && args.every((a) => typeof a === "string"), `runTool hands ${JSON.stringify(args)} to ${JSON.stringify(bin)} as its argv, and a value that is not text is spawned as its own string`);
  return spawnSync(bin, args, { encoding: "utf8", maxBuffer: SPAWN_MAX_BUFFER });
}

function touchedPaths(base) {
  assert(typeof base === "string" && base.length > 0, `the judged set starts at ${JSON.stringify(base)}...HEAD, and a base that is not a ref reads as no touched file at all`);
  const range = runTool("git", ["diff", "--name-only", "--no-renames", `${base}...HEAD`]);
  if (range.status !== 0) {
    return { error: `cannot read the diff against ${base} (${range.stderr.trim() || `git diff exited ${range.status}`})` };
  }
  const worktree = runTool("git", ["diff", "--name-only", "--no-renames", "HEAD"]);
  if (worktree.status !== 0) {
    return { error: `cannot read the worktree changes (${worktree.stderr.trim() || `git diff exited ${worktree.status}`})` };
  }
  const untracked = runTool("git", ["ls-files", "--others", "--exclude-standard"]);
  if (untracked.status !== 0) {
    return { error: `cannot read the untracked files (${untracked.stderr.trim() || `git exited ${untracked.status}`})` };
  }
  const outs = [range.stdout, worktree.stdout, untracked.stdout];
  const paths = outs.flatMap((out) => out.split("\n"))
    .map((line) => line.trim())
    .filter(Boolean);
  assert(paths.every((p) => !p.startsWith("/") && !p.startsWith("../")), `the ${paths.length} touched path(s) are matched against the tool's own repo-relative file paths, and an absolute or escaping one matches none of them, so the step reports a clean snapshot for files it did judge`);
  return { paths: [...new Set(paths)].sort() };
}

function judgedProduction(paths) {
  assert(Array.isArray(paths), `judgedProduction keeps the authored production files of ${typeof paths}, and anything that is not a list reports no touched file and answers that there is nothing to judge`);
  assert(paths.every((p) => typeof p === "string"), `every touched path is tested for its extension and its segments, and a path that is not text throws before the step answers`);
  return paths.filter((p) => {
    if (!p.endsWith(".mjs") && !p.endsWith(".sh")) return false;
    if (p.endsWith(".test.mjs")) return false;
    if (/^(vito\/front-end|\.sandcastle|guards|payload)\//.test(p)) return false;
    const segments = p.split("/");
    if (segments.includes("test") || segments.includes("harness") || segments.includes("fixtures")) return false;
    return true;
  });
}

function comparisonFindings(jsonText) {
  assert(typeof jsonText === "string", `the comparison's answer is JSON.parsed from ${typeof jsonText}, and anything else is parsed as its own text and recorded as output the step could not read`);
  try {
    const parsed = JSON.parse(jsonText);
    const findings = Array.isArray(parsed?.findings) ? parsed.findings : [];
    assert(findings.every((f) => f !== null && typeof f === "object" && !Array.isArray(f)), `each row of the tool's findings is read for its rule and its biomarker, and a row that is not a record carries no biomarker at all — the comparison is recorded as carrying nothing`);
    return {
      carried: findings.filter((f) => f?.rule === "untested_complexity" || f?.biomarker_type === "untested_complexity"),
    };
  } catch {
    return { unreadable: true };
  }
}

function basisWord(details) {
  assert(details === undefined || typeof details === "object", `basisWord reads the capture's basis and tier off ${JSON.stringify(details)}, and details that are neither absent nor a record are read as no basis and no tier at all`);
  assert(details?.coverage_basis === undefined || typeof details.coverage_basis === "string", `basisWord reads ${JSON.stringify(details?.coverage_basis)} as what a coverage capture established, and a basis that is not text is output this step cannot read — it fails closed here instead of wording the finding from a field it could not parse`);
  const basis = details?.coverage_basis;
  const tier = details?.coverage_tier;
  if (basis === MEASURED) return MEASURED;
  if (basis === "estimated" && (tier === "direct" || tier === "reached")) return ESTIMATED;
  return UNVERIFIED;
}

function findingLine(f) {
  assert(f !== null && typeof f === "object", `findingLine renders one row of ${JSON.stringify(f)}, and a row that is not a record throws on the fields the row is built from, in the middle of a report`);
  assert(typeof f.file_path === "string", `the row names the file it flags (${JSON.stringify(f.file_path)}), and a finding that carries no path prints a row the operator cannot open`);
  const d = f.details || {};
  const name = f.function_name || d.symbol || "(anonymous)";
  const line = d.symbol_line ?? f.line_start ?? f.line_number ?? "?";
  const crap = d.crap != null ? ` CRAP ${d.crap}` : "";
  const severity = f.severity ? ` [${f.severity}]` : "";
  return `   ${f.file_path}:${line} ${name}${crap}${severity} — ${basisWord(f.details)}`;
}

function summarize(findings) {
  assert(Array.isArray(findings), `summarize counts ${typeof findings} row by row for the basis each one rests on, and anything that is not a list reports no flagged function for a snapshot full of them`);
  let measured = 0;
  let estimated = 0;
  let unverified = 0;
  for (const f of findings) {
    const word = basisWord(f.details);
    if (word === MEASURED) measured++;
    else if (word === ESTIMATED) estimated++;
    else unverified++;
  }
  assert(measured + estimated + unverified === findings.length, `the summary reports ${measured} measured, ${estimated} estimated and ${unverified} unverified against ${findings.length} flagged function(s), and a count that does not add up misreports how many claims rest on a capture`);
  return { measured, estimated, unverified };
}

function runComparison(args) {
  assert(typeof args?.base === "string", `the comparison is run against ${JSON.stringify(args?.base)}...HEAD, and a base that is not text answers for a range no commit names`);
  assert(typeof args?.repowise === "string", `the comparison is run by ${JSON.stringify(args?.repowise)}, and a tool that is not text answers a spawn error this step would record as a failed analysis`);
  const check = runTool(args.repowise, [
    "health", "check", `${args.base}...HEAD`, "--format", "json",
  ]);
  if (check.status === 0 || check.status === 1) {
    const parsed = comparisonFindings(check.stdout);
    if (parsed.unreadable) {
      return `   reachability: comparison ${args.base}...HEAD — output unreadable, snapshot follows`;
    }
    if (parsed.carried.length > 0) {
      return `   reachability: comparison ${args.base}...HEAD — the change gate carries ${parsed.carried.length} untested-complexity finding(s)`;
    }
    return `   reachability: comparison ${args.base}...HEAD — the change gate carries no untested-complexity findings (it judges code shape only), snapshot follows`;
  }
  const reason = String(check.stdout || "").split("\n").map((s) => s.trim()).filter(Boolean)[0]
    || String(check.stderr || "").split("\n").map((s) => s.trim()).filter(Boolean)[0]
    || `repowise health check exited ${check.status}`;
  return `   reachability: comparison ${args.base}...HEAD — could not evaluate (${reason}), snapshot follows`;
}

function readSnapshot(recompute) {
  if (recompute.status !== 0) {
    const tail = (recompute.stderr || "").trim().split("\n").slice(-3).join("\n");
    return { error: `the working-tree analysis exited ${recompute.status}`, tail };
  }
  try {
    const report = JSON.parse(recompute.stdout);
    assert(report !== null && typeof report === "object" && !Array.isArray(report), `the working-tree analysis answered ${JSON.stringify(report)}, which is not a record carrying a findings list, so the step would report a clean snapshot for a run it never read`);
    const rows = report.findings;
    assert(rows === undefined || Array.isArray(rows), `the working-tree analysis carried ${JSON.stringify(rows)} where its findings list belongs, and a list that is not one is read as a clean snapshot for a run it never saw`);
    return { findings: Array.isArray(rows) ? rows : [] };
  } catch {
    return { error: "the working-tree analysis's JSON could not be read", tail: "" };
  }
}

function snapshotFindings(snapshot, judged) {
  assert(Array.isArray(snapshot?.findings), `snapshotFindings reads ${typeof snapshot?.findings} row by row for the biomarker, and anything that is not a list reports a clean snapshot for a run that may carry findings`);
  assert(Array.isArray(judged), `the snapshot is kept to ${typeof judged}, and anything that is not the judged list keeps every file the tool reported instead of the ones this change touched`);
  const judgedSet = new Set(judged);
  return snapshot.findings
    .filter((f) => f?.biomarker_type === "untested_complexity" && judgedSet.has(f.file_path))
    .sort((a, b) => (b.details?.crap ?? 0) - (a.details?.crap ?? 0) || (a.file_path || "").localeCompare(b.file_path || ""));
}

function reportFindings(findings, judgedCount) {
  assert(Array.isArray(findings), `the report prints ${typeof findings} row by row, and anything that is not a list tells the operator the snapshot carries nothing`);
  assert(Number.isInteger(judgedCount), `the report counts the touched production file(s) as ${judgedCount}, and a judged count that is not a whole number of files describes a set that does not exist`);
  process.stdout.write("   reachability: snapshot — no base comparison available, touched files only\n");
  if (findings.length === 0) {
    process.stdout.write(`   reachability: no untested-complexity findings on the ${judgedCount} touched production file(s)\n`);
    process.exit(0);
  }
  for (const f of findings) process.stdout.write(findingLine(f) + "\n");
  const { measured, estimated, unverified } = summarize(findings);
  process.stdout.write(
    `   reachability: ${findings.length} function(s) flagged ` +
    `(${measured} measured, ${estimated} estimated, ${unverified} unverified); ` +
    "only a measured finding may support a refusal\n",
  );
  process.exit(0);
}

const args = parseArgs(process.argv.slice(2));
if (!args) {
  process.stderr.write("reachability: usage: node reachability-gate.mjs --base <ref> --repowise <bin>\n");
  process.exit(2);
}
const touched = touchedPaths(args.base);
if (touched.error) {
  process.stderr.write(`   reachability: FAIL — ${touched.error}\n`);
  process.exit(1);
}
const judged = judgedProduction(touched.paths);
if (judged.length === 0) {
  process.stdout.write("   reachability: no authored production .mjs/.sh files touched — nothing to judge\n");
  process.exit(0);
}

process.stdout.write(runComparison(args) + "\n");

const snapshot = readSnapshot(runTool(args.repowise, [
  "health", "--recompute", "--scope", "production", "--format", "json",
]));
if (snapshot.error) {
  process.stderr.write(`   reachability: FAIL — ${snapshot.error}\n`);
  if (snapshot.tail) process.stderr.write(snapshot.tail + "\n");
  process.exit(1);
}
reportFindings(snapshotFindings(snapshot, judged), judged.length);
