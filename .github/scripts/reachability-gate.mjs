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

import { spawnSync } from "node:child_process";

const SPAWN_MAX_BUFFER = 256 * 1024 * 1024;
const MEASURED = "measured";
const ESTIMATED = "estimated — pairing-based reach";
const UNVERIFIED = "unverified — capture provenance not established";

function parseArgs(argv) {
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
  return args.repowise ? args : null;
}

function git(args) {
  return spawnSync("git", args, { encoding: "utf8", maxBuffer: SPAWN_MAX_BUFFER });
}

function touchedPaths(base) {
  const range = git(["diff", "--name-only", "--no-renames", `${base}...HEAD`]);
  if (range.status !== 0) {
    return { error: `cannot read the diff against ${base} (${range.stderr.trim() || `git diff exited ${range.status}`})` };
  }
  const worktree = git(["diff", "--name-only", "--no-renames", "HEAD"]);
  if (worktree.status !== 0) {
    return { error: `cannot read the worktree changes (${worktree.stderr.trim() || `git diff exited ${worktree.status}`})` };
  }
  const untracked = git(["ls-files", "--others", "--exclude-standard"]);
  if (untracked.status !== 0) {
    return { error: `cannot read the untracked files (${untracked.stderr.trim() || `git exited ${untracked.status}`})` };
  }
  const paths = [range.stdout, worktree.stdout, untracked.stdout]
    .flatMap((out) => out.split("\n"))
    .map((line) => line.trim())
    .filter(Boolean);
  return { paths: [...new Set(paths)].sort() };
}

function judgedProduction(paths) {
  return paths.filter((p) => {
    if (!p.endsWith(".mjs") && !p.endsWith(".sh")) return false;
    if (p.endsWith(".test.mjs")) return false;
    if (p.startsWith("vito/front-end/") || p.startsWith(".sandcastle/")) return false;
    const segments = p.split("/");
    if (segments.includes("test") || segments.includes("harness") || segments.includes("fixtures")) return false;
    return true;
  });
}

function firstLine(text) {
  for (const line of (text || "").split("\n")) {
    const t = line.trim();
    if (t) return t;
  }
  return "";
}

function runTool(bin, args) {
  return spawnSync(bin, args, { encoding: "utf8", maxBuffer: SPAWN_MAX_BUFFER });
}

function comparisonFindings(jsonText) {
  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return { unreadable: true };
  }
  const findings = Array.isArray(parsed?.findings) ? parsed.findings : [];
  return {
    carried: findings.filter((f) => f?.rule === "untested_complexity" || f?.biomarker_type === "untested_complexity"),
  };
}

function basisWord(details) {
  if (details?.coverage_basis === "measured") return MEASURED;
  const tier = details?.coverage_tier;
  if (details?.coverage_basis === "estimated" && (tier === "direct" || tier === "reached")) return ESTIMATED;
  return UNVERIFIED;
}

function findingLine(f) {
  const d = f.details || {};
  const name = f.function_name || d.symbol || "(anonymous)";
  const line = d.symbol_line ?? f.line_start ?? f.line_number ?? "?";
  const crap = d.crap != null ? ` CRAP ${d.crap}` : "";
  const severity = f.severity ? ` [${f.severity}]` : "";
  return `   ${f.file_path}:${line} ${name}${crap}${severity} — ${basisWord(d)}`;
}

function summarize(findings) {
  let measured = 0;
  let estimated = 0;
  let unverified = 0;
  for (const f of findings) {
    const word = basisWord(f.details || {});
    if (word === MEASURED) measured++;
    else if (word === ESTIMATED) estimated++;
    else unverified++;
  }
  return { measured, estimated, unverified };
}

function runComparison(args) {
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
  const reason = firstLine(check.stdout) || firstLine(check.stderr) || `repowise health check exited ${check.status}`;
  return `   reachability: comparison ${args.base}...HEAD — could not evaluate (${reason}), snapshot follows`;
}

function readSnapshot(recompute) {
  if (recompute.status !== 0) {
    const tail = (recompute.stderr || "").trim().split("\n").slice(-3).join("\n");
    return { error: `the working-tree analysis exited ${recompute.status}`, tail };
  }
  try {
    const report = JSON.parse(recompute.stdout);
    return { findings: Array.isArray(report?.findings) ? report.findings : [] };
  } catch {
    return { error: "the working-tree analysis's JSON could not be read", tail: "" };
  }
}

function snapshotFindings(snapshot, judged) {
  const judgedSet = new Set(judged);
  return snapshot.findings
    .filter((f) => f?.biomarker_type === "untested_complexity" && judgedSet.has(f.file_path))
    .sort((a, b) => (b.details?.crap ?? 0) - (a.details?.crap ?? 0) || (a.file_path || "").localeCompare(b.file_path || ""));
}

function reportFindings(findings, judgedCount) {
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

function main() {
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
}

main();
