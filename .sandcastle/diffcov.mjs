#!/usr/bin/env node
/**
 * Seam: the changed-line (diff) coverage scorer behind the landing boundary's
 * `coverage` gate (#654; the rule is #640's — fixed there, this module is the
 * code behind it; ADR-0059 carries the ruling and the scope decisions).
 *
 * The rule, verbatim: for the landing's `git diff -U0 --no-renames`, every
 * added line that is a candidate line must carry a DA count >= 1 in the
 * js-lcov.info capture the whole-tree gate produced for exactly the judged
 * tree. A candidate line is an added line in an in-scope file that is neither
 * blank nor brace-only (its non-whitespace content is not only `{` and `}`).
 * In-scope means `".mjs" only`: a tracked .mjs outside the excluded segments
 * (test/, node_modules/, fixtures/, dist/, coverage/) and outside
 * vito/front-end/, with a .sandcastle/ twin remapped to its source twin (the
 * same set test/lib/v8tolcov.mjs emits). Hand-written shell outside bin/ has
 * no measured basis at the boundary (the bash tracer's +44%, ADR-0040's macOS
 * band) and refuses unmeasured instead of passing silently.
 *
 * Measured-only: the scorer refuses whenever the capture has no basis for a
 * judged candidate — a missing or stale lcov, an in-scope file absent from the
 * capture, or a record with no DA rows — naming the file (and line, for
 * uncovered measured lines), and printing the re-run command. A did-not-run
 * outcome is a failure at a gate, never a pass (ADR-0047).
 *
 * Exit codes: 0 = verdict pass; 1 = verdict refuse (always with a JSON
 * verdict under --json); 2 = the scorer could not run at all.
 */

import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const MEASURED_EXT = ".mjs";
const EXCLUDED_SEGMENTS = ["node_modules/", "test/", "fixtures/", "dist/", "coverage/"];
const EXCLUDED_PREFIXES = ["vito/front-end/"];
const MJS_RE = /\.mjs$/;
const SHELL_RE = /\.sh$/;
const OUT_OF_SCOPE_PREFIXES = ["bin/"];

function usage() {
  return "usage: node diffcov.mjs --root <repo> --base <ref> [--head <treeish|worktree>] --lcov <js-lcov.info> [--json <out>]";
}

function fail(msg, code = 2) {
  console.error(msg);
  process.exit(code);
}

function gitOut(root, args) {
  const r = spawnSync("git", ["-C", root, "-c", "core.quotepath=off", ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) fail(`git ${args[0]} failed: ${String(r.stderr || r.stdout || "").trim()}`);
  return r.stdout;
}

/**
 * The diff (`git diff -U0 --no-renames`) with each hunk's new-side line
 * numbers resolved: Map<path, Set<line>> of added lines only. `head` may be a
 * commit, a tree oid, or omitted — omitted diffs the index against `base`
 * (the scorer runs against a full tree in the gate, but the worktree form
 * keeps it independently runnable).
 */
function diffNewPath(raw) {
  const p = raw.slice(4).trim();
  return p === "/dev/null" ? null : p.replace(/^b\//, "");
}

function recordAddedLine(byFile, path, newLine) {
  let set = byFile.get(path);
  if (!set) byFile.set(path, (set = new Set()));
  set.add(newLine);
}

function hunkNewStart(raw) {
  const m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(raw);
  return m ? Number.parseInt(m[1], 10) : -1;
}

export function addedLinesByFile({ root, base, head = null }) {
  const out = gitOut(root, ["diff", "-U0", "--no-renames", base, ...(head === null ? [] : [head])]);
  const byFile = new Map();
  let path = null;
  let newLine = -1;
  for (const raw of out.split("\n")) {
    if (raw.startsWith("diff --git ")) {
      path = null;
      continue;
    }
    if (raw.startsWith("+++ ")) {
      path = diffNewPath(raw);
      continue;
    }
    if (raw.startsWith("@@ ")) {
      newLine = path ? hunkNewStart(raw) : -1;
      continue;
    }
    if (newLine >= 0 && raw.startsWith("+")) {
      if (path) recordAddedLine(byFile, path, newLine);
      newLine += 1;
    }
  }
  return byFile;
}

/**
 * A candidate line is an added line that is neither blank nor brace-only:
 * strip all whitespace; what remains must be non-empty and not only braces.
 */
export function isCandidateLine(line) {
  const stripped = line.replace(/\s/g, "");
  return stripped !== "" && !/^[{}]*$/.test(stripped);
}

function excludedRel(rel) {
  const norm = rel.replace(/\\/g, "/");
  if (EXCLUDED_SEGMENTS.some((s) => norm.includes(`/${s}`) || norm.startsWith(s))) return true;
  if (EXCLUDED_PREFIXES.some((p) => norm === p.replace(/\/$/, "") || norm.startsWith(p))) return true;
  return false;
}

function classifyPath(rel) {
  const norm = rel.replace(/\\/g, "/");
  if (MJS_RE.test(norm)) {
    return { kind: excludedRel(norm) ? "excluded" : "mjs" };
  }
  if (SHELL_RE.test(norm)) {
    return { kind: OUT_OF_SCOPE_PREFIXES.some((p) => norm.startsWith(p)) ? "excluded" : "shell" };
  }
  return { kind: "out" };
}

/**
 * Remap of .sandcastle/ twins to source twins, taken from the JUDGED tree
 * itself (a treeish, or the index when head is null): for each tracked
 * .sandcastle/foo.mjs with exactly one same-basename source twin elsewhere,
 * the twin's diff lines are judged at the source path (test/lib/v8tolcov.mjs's
 * rule, mirrored here).
 */
export function twinMapFromTreeish(root, head) {
  const list = head === null
    ? gitOut(root, ["ls-files", "-c"])
    : gitOut(root, ["ls-tree", "-r", "--name-only", head]);
  const paths = list.split("\n").map((p) => p.trim()).filter((p) => p && MJS_RE.test(p));
  const twins = new Map();
  const byBase = new Map();
  for (const p of paths) {
    const norm = p.replace(/\\/g, "/");
    if (norm.startsWith(".sandcastle/")) twins.set(norm, null);
    else {
      const base = norm.split("/").pop();
      if (!byBase.has(base)) byBase.set(base, []);
      byBase.get(base).push(norm);
    }
  }
  const map = new Map();
  for (const [twin] of twins) {
    const base = twin.split("/").pop();
    const candidates = byBase.get(base) ?? [];
    if (candidates.length === 1) map.set(twin, candidates[0]);
  }
  return map;
}

/**
 * Parse the lcov file into Map<SF, Map<line, count>> — only files with at
 * least one DA row get an entry; an SF block with none is absent on purpose
 * (an empty or DA-less record is no measured basis).
 */
export function parseLcovDA(text) {
  const map = new Map();
  let sf = null;
  let da = null;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("SF:")) {
      sf = line.slice(3).trim();
      da = null;
      continue;
    }
    if (line.startsWith("DA:")) {
      if (!sf) continue;
      if (!da) map.set(sf, (da = new Map()));
      const m = /^DA:(\d+),(\d+)/.exec(line);
      if (m) da.set(Number.parseInt(m[1], 10), Number.parseInt(m[2], 10));
      continue;
    }
    if (line.startsWith("end_of_record")) {
      sf = null;
      da = null;
    }
  }
  return map;
}

function candidateLineSet(lines, diffLines) {
  const set = new Set();
  for (const line of diffLines) {
    const text = lines[line - 1];
    if (text === undefined) { set.add(line); continue; }
    if (isCandidateLine(text)) set.add(line);
  }
  return set;
}

function lineTexts(root, rel, head) {
  if (head === null) {
    try {
      return readFileSync(join(root, rel), "utf8").split("\n");
    } catch {
      return [];
    }
  }
  const r = spawnSync("git", ["-C", root, "show", `${head}:${rel}`], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) return [];
  return String(r.stdout).split("\n");
}

/**
 * The score: verdict +, on refusal, the exact `path:line` list (kind
 * "coverage"), the unmeasured files and touched shell (kind "unmeasured"),
 * and a repair sentence naming the re-run command.
 */
function judgeDiffPaths(diffLines, twins, skipped) {
  const judged = new Map();
  const shellFiles = [];
  for (const [path, added] of diffLines) {
    const norm = path.replace(/\\/g, "/");
    const cls = classifyPath(norm);
    if (cls.kind === "out" || cls.kind === "excluded") {
      skipped.outOfScope += added.size;
      continue;
    }
    if (cls.kind === "shell") {
      shellFiles.push(norm);
      continue;
    }
    let target = norm;
    if (norm.startsWith(".sandcastle/")) {
      const mapped = twins.get(norm);
      if (!mapped) {
        skipped.outOfScope += added.size;
        continue;
      }
      target = mapped;
      skipped.twinsRemapped += added.size;
    }
    let entry = judged.get(target);
    if (!entry) judged.set(target, (entry = { diffLines: new Set(), twinPaths: [] }));
    if (target !== norm) entry.twinPaths.push(norm);
    for (const line of added) entry.diffLines.add(line);
  }
  return { judged, shellFiles };
}

function candidateAndUncovered({ root, head, judged, da, skipped }) {
  const uncovered = [];
  const unmeasuredFiles = [];
  let judgedCandidates = 0;
  for (const [path, entry] of judged) {
    const texts = lineTexts(root, path, head);
    const candidates = candidateLineSet(texts, entry.diffLines);
    skipped.nonCandidates += entry.diffLines.size - candidates.size;
    judgedCandidates += candidates.size;
    const counts = da.get(path);
    if (!counts || counts.size === 0) {
      unmeasuredFiles.push(path);
      continue;
    }
    for (const line of [...candidates].sort((a, b) => a - b)) {
      const count = counts.get(line);
      if (count === undefined || count < 1) uncovered.push(`${path}:${line}`);
    }
  }
  return { uncovered, unmeasuredFiles, judgedCandidates };
}

function emptyDiffVerdict(skipped, lcovReadable, lcovPath) {
  return {
    verdict: "pass",
    kind: null,
    missingCapture: false,
    lines: [],
    unmeasuredFiles: [],
    shellFiles: [],
    judged: { files: 0, lines: 0 },
    skipped,
    repair: null,
    detail: `the diff adds no in-scope file — ${skipped.outOfScope} added line${skipped.outOfScope === 1 ? "" : "s"} outside the judged set (${lcovReadable ? "capture present" : "no capture"})`,
  };
}

function noCaptureVerdict(lcovPath) {
  return {
    verdict: "refuse",
    kind: "unmeasured",
    missingCapture: true,
    lines: [],
    unmeasuredFiles: [],
    shellFiles: [],
    repair: "the changed-line coverage gate is measured-only (ADR-0059): the capture it scores is missing or unreadable, so it refuses, never passes. Re-run bin/afk.sh's end-of-run sync so the whole-tree gate produces a fresh capture for the judged tree.",
    detail: `no readable capture at ${lcovPath}`,
  };
}

function unmeasuredVerdict(shellFiles, unmeasuredFiles) {
  const why = [];
  if (shellFiles.length > 0) {
    why.push(
      `hand-written shell outside bin/ has no measured basis at the boundary (${shellFiles.join(", ")}) — the bash tracer's +44% (ADR-0040's macOS band) does not fit the whole-tree bound, so the scope decision refuses rather than passes silently (ADR-0059)`,
    );
  }
  if (unmeasuredFiles.length > 0) {
    why.push(
      `the capture has no measured basis for ${unmeasuredFiles.join(", ")} — the file is absent from the lcov or its record has no DA rows, so the gate refuses instead of guessing`,
    );
  }
  return {
    verdict: "refuse",
    kind: "unmeasured",
    missingCapture: false,
    lines: [],
    unmeasuredFiles,
    shellFiles,
    repair: `${why.join("; ")} — a did-not-run outcome is a failure at a gate, never a pass (ADR-0047). The repair is a test whose run executes the file (it must appear in the capture with DA rows), committed to afk/staging.`,
    detail: `unmeasured: ${[...shellFiles, ...unmeasuredFiles].join(", ")}`,
  };
}

function uncoveredVerdict(uncovered) {
  const n = uncovered.length;
  return {
    verdict: "refuse",
    kind: "coverage",
    missingCapture: false,
    lines: uncovered,
    unmeasuredFiles: [],
    shellFiles: [],
    repair: `the changed-line coverage gate refuses (the rule is #640's, ADR-0059): ${n} added candidate line${n === 1 ? "" : "s"} in the landing's diff never executed under the suite's capture: ${uncovered.join(", ")}. The repair is a test that executes the named lines, committed to afk/staging — the next boundary re-runs the gate and lands.`,
    detail: `${n} uncovered changed line${n === 1 ? "" : "s"}`,
  };
}

function passVerdict({ judgedSize, judgedCandidates, skipped, lcovPath }) {
  return {
    verdict: "pass",
    kind: null,
    missingCapture: false,
    lines: [],
    unmeasuredFiles: [],
    shellFiles: [],
    judged: { files: judgedSize, lines: judgedCandidates },
    skipped,
    repair: null,
    detail: `${judgedCandidates} candidate line${judgedCandidates === 1 ? "" : "s"} across ${judgedSize} in-scope .mjs file${judgedSize === 1 ? "" : "s"} — every added line measured covered by ${lcovPath}`,
  };
}

function readLcovBasis(lcovPath) {
  try {
    return { da: parseLcovDA(readFileSync(lcovPath, "utf8")), readable: true };
  } catch {
    return { da: new Map(), readable: false };
  }
}

export function scoreDiffCoverage({ root, base, head = null, lcovPath }) {
  const basis = readLcovBasis(lcovPath);
  const diffLines = addedLinesByFile({ root, base, head });
  const skipped = { nonCandidates: 0, outOfScope: 0, twinsRemapped: 0 };
  const { judged, shellFiles } = judgeDiffPaths(diffLines, twinMapFromTreeish(root, head), skipped);
  if (judged.size === 0 && shellFiles.length === 0) return emptyDiffVerdict(skipped, basis.readable, lcovPath);
  if (!basis.readable) return noCaptureVerdict(lcovPath);
  const { uncovered, unmeasuredFiles, judgedCandidates } = candidateAndUncovered({ root, head, judged, da: basis.da, skipped });
  if (shellFiles.length > 0 || unmeasuredFiles.length > 0) return unmeasuredVerdict(shellFiles, unmeasuredFiles);
  if (uncovered.length > 0) return uncoveredVerdict(uncovered);
  return passVerdict({ judgedSize: judged.size, judgedCandidates, skipped, lcovPath });
}

function cliFlags(argv) {
  const get = (flag) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  return { root: get("--root"), base: get("--base"), head: get("--head") ?? null, lcov: get("--lcov"), json: get("--json") };
}

function writeVerdictFile(jsonPath, verdict) {
  try {
    mkdirSync(resolve(jsonPath, ".."), { recursive: true });
    writeFileSync(jsonPath, JSON.stringify(verdict, null, 2) + "\n");
  } catch (e) {
    fail(`cannot write --json ${jsonPath}: ${e?.message ?? e}`);
  }
}

export function runCli(argv) {
  const { root: rootArg, base, head, lcov: lcovArg, json: jsonPath } = cliFlags(argv);
  if (!rootArg || !base || !lcovArg) {
    console.error(usage());
    process.exit(2);
  }
  const root = resolve(rootArg);
  const verdict = scoreDiffCoverage({ root, base, head, lcovPath: isAbsolute(lcovArg) ? lcovArg : resolve(root, lcovArg) });
  if (jsonPath) writeVerdictFile(jsonPath, verdict);
  console.log(JSON.stringify(verdict, null, 2));
  if (verdict.verdict === "pass") {
    console.error(`diffcov: pass — ${verdict.detail}`);
    process.exit(0);
  }
  console.error(`diffcov: refuse (${verdict.kind}) — ${verdict.detail}`);
  console.error(`diffcov: repair — ${verdict.repair}`);
  console.error(`diffcov: re-run — node ${fileURLToPath(import.meta.url)} --root <repo> --base <base> --head <tree> --lcov <js-lcov.info> --json <out>`);
  process.exit(1);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli(process.argv.slice(2));
}
