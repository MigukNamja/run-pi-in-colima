#!/usr/bin/env node
/**
 * Seam: the changed-line (diff) coverage scorer behind the landing boundary's
 * `coverage` gate (#654; the rule is #640's — fixed there, this module is the
 * code behind it; ADR-0060 carries the ruling and the scope decisions).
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
 * no measured basis at the boundary — the boundary's capture is node-V8 (no
 * .sh rows possible) and the repo's shell tracer normalizes bin/ alone
 * (test/lib/bashcov.sh:100) — so it refuses as kind "untraceable", a human's
 * repair, except for the SHELL_EXEMPT wiring paths (ADR-0061), which are
 * judged by their owning suite at whole-file scope.
 *
 * Measured-only: the scorer refuses whenever the capture has no basis for a
 * judged candidate — a missing or stale lcov, an in-scope file absent from the
 * capture, or a record with no DA rows — naming the file (and line, for
 * uncovered measured lines), and printing the re-run command. A did-not-run
 * outcome is a failure at a gate, never a pass (ADR-0047).
 *
 * Key-verify (#663, ADR-0065): before any line is scored, the capture is
 * checked against the judged tree itself — every SF path must resolve inside
 * the judged tree, and every judged file's measured span must fit the file
 * the tree actually carries. A record grown over a different tree or a
 * different worktree (a session's host-root capture repro planted into the
 * boundary's basis) names paths or spans the judged tree cannot own and
 * refuses as kind "unmeasured" with a foreign-basis detail — it is never
 * scored, because scoring someone else's run is how a landing inherits
 * coverage it never earned.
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

const SHELL_EXEMPT = new Map([
  [
    ".github/scripts/verify-local.sh",
    "the local mirror's own step list — every gate step is wired here, so refusing it would refuse the act of adding a gate; executed by test/verifylocal.test.mjs at 33 invocation sites",
  ],
  [
    ".github/scripts/suite-log-verdict.sh",
    "the suite log verdict the mirror and the CI job both read; executed by test/suitelogverdict paths across citestjob, citripwire, domainmap, pushgate and verifylocal",
  ],
  [
    ".github/scripts/main-red-tripwire.sh",
    "the main-red tripwire the mirror runs; executed by test/citripwire.test.mjs",
  ],
  [
    ".github/scripts/straggler-close.sh",
    "the straggler closer the boundary's close path runs; executed by test/straggler.test.mjs, citripwire and commitmsg",
  ],
]);

function usage() {
  return `usage: node diffcov.mjs --root <repo> --base <ref> [--head <treeish|worktree>] --lcov <js-lcov.info> [--json <out>]\n       node diffcov.mjs --scope-check --root <repo> --base <ref> [--head <treeish|worktree>] [--json <out>]`;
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

export function classifyPath(rel) {
  const norm = rel.replace(/\\/g, "/");
  if (MJS_RE.test(norm)) {
    return { kind: excludedRel(norm) ? "excluded" : "mjs" };
  }
  if (SHELL_RE.test(norm)) {
    if (excludedRel(norm) || OUT_OF_SCOPE_PREFIXES.some((p) => norm.startsWith(p))) return { kind: "excluded" };
    return { kind: SHELL_EXEMPT.has(norm) ? "exempt-shell" : "shell" };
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
 * "coverage"), the unmeasured `.mjs` files (kind "unmeasured"), the touched
 * shell outside bin/ that has no tracer at all (kind "untraceable", ADR-0061),
 * and a repair sentence naming the re-run command.
 */
function judgeDiffPaths(diffLines, twins, skipped) {
  const judged = new Map();
  const shellFiles = [];
  const exemptShell = [];
  const skippedKinds = new Set(["out", "excluded"]);
  for (const [path, added] of diffLines) {
    const norm = path.replace(/\\/g, "/");
    const cls = classifyPath(norm);
    if (skippedKinds.has(cls.kind)) {
      skipped.outOfScope += added.size;
      continue;
    }
    if (cls.kind === "exempt-shell") {
      exemptShell.push(norm);
      skipped.exemptShell += added.size;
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
  return { judged, shellFiles, exemptShell };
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

function emptyDiffVerdict(skipped, lcovReadable, lcovPath, exemptShell = []) {
  const exempt = exemptShell.length > 0 ? `; ${exemptShell.join(", ")} is exempt wiring (ADR-0061)` : "";
  const outside = skipped.outOfScope + (skipped.exemptShell ?? 0);
  return {
    verdict: "pass",
    kind: null,
    missingCapture: false,
    lines: [],
    unmeasuredFiles: [],
    shellFiles: [],
    exemptShell,
    judged: { files: 0, lines: 0 },
    skipped,
    repair: null,
    detail: `the diff adds no in-scope file — ${outside} added line${outside === 1 ? "" : "s"} outside the judged set or exempt wiring (${lcovReadable ? "capture present" : "no capture"})${exempt}`,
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
    exemptShell: [],
    repair: "the changed-line coverage gate is measured-only (ADR-0060): the capture it scores is missing or unreadable, so it refuses, never passes. Re-run bin/afk.sh's end-of-run sync so the whole-tree gate produces a fresh capture for the judged tree.",
    detail: `no readable capture at ${lcovPath}`,
  };
}

function untraceableVerdict(shellFiles) {
  return {
    verdict: "refuse",
    kind: "untraceable",
    missingCapture: false,
    lines: [],
    unmeasuredFiles: [],
    shellFiles,
    exemptShell: [],
    repair:
      `the landing touches hand-written shell outside bin/ that no boundary capture can measure (${shellFiles.join(", ")}): the whole-tree capture is node-V8, which cannot emit a .sh record, and the repo's shell tracer normalizes bin/ alone (test/lib/bashcov.sh:100). A test cannot repair this — the line has no measured basis at the boundary at all (ADR-0061). ` +
      `A human lands it: run \`bash bin/lib/afksync.sh --preflight\`, then merge \`afk/staging\` yourself (a human's merge never meets this launcher-only gate, ADR-0060 decision 5). If the file is gate wiring instead, widen SHELL_EXEMPT in afk-run/src/diffcov.mjs with its reason — a deliberate edit, never a bypass.`,
    detail: `untraceable: ${shellFiles.join(", ")} — no tracer for shell outside bin/ at the boundary (needs a human landing)`,
  };
}

function unmeasuredVerdict(unmeasuredFiles) {
  const why = [
    `the capture has no measured basis for ${unmeasuredFiles.join(", ")} — the file is absent from the lcov or its record has no DA rows, so the gate refuses instead of guessing`,
  ];
  return {
    verdict: "refuse",
    kind: "unmeasured",
    missingCapture: false,
    lines: [],
    unmeasuredFiles,
    shellFiles: [],
    exemptShell: [],
    repair: `${why.join("; ")} — a did-not-run outcome is a failure at a gate, never a pass (ADR-0047). The repair is a test whose run executes the file (it must appear in the capture with DA rows), committed to afk/staging.`,
    detail: `unmeasured: ${unmeasuredFiles.join(", ")}`,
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
    exemptShell: [],
    repair: `the changed-line coverage gate refuses (the rule is #640's, ADR-0060): ${n} added candidate line${n === 1 ? "" : "s"} in the landing's diff never executed under the suite's capture: ${uncovered.join(", ")}. The repair is a test that executes the named lines, committed to afk/staging — the next boundary re-runs the gate and lands.`,
    detail: `${n} uncovered changed line${n === 1 ? "" : "s"}`,
  };
}

function passVerdict({ judgedSize, judgedCandidates, skipped, lcovPath, exemptShell }) {
  const exempt = exemptShell.length > 0 ? `; ${exemptShell.join(", ")} is exempt wiring (ADR-0061)` : "";
  return {
    verdict: "pass",
    kind: null,
    missingCapture: false,
    lines: [],
    unmeasuredFiles: [],
    shellFiles: [],
    exemptShell,
    judged: { files: judgedSize, lines: judgedCandidates },
    skipped,
    repair: null,
    detail: `${judgedCandidates} candidate line${judgedCandidates === 1 ? "" : "s"} across ${judgedSize} in-scope .mjs file${judgedSize === 1 ? "" : "s"} — every added line measured covered by ${lcovPath}${exempt}`,
  };
}

function scopeCheckVerdict({ shellFiles, exemptShell, judged }) {
  if (shellFiles.length > 0) return untraceableVerdict(shellFiles);
  const exempt = exemptShell.length > 0 ? `; ${exemptShell.join(", ")} is exempt wiring (ADR-0061)` : "";
  return {
    verdict: "pass",
    kind: null,
    missingCapture: false,
    lines: [],
    unmeasuredFiles: [],
    shellFiles: [],
    exemptShell,
    judged,
    skipped: { nonCandidates: 0, outOfScope: 0, twinsRemapped: 0, exemptShell: 0 },
    repair: null,
    detail: `scope check only (no capture scored): ${judged.files} in-scope .mjs file${judged.files === 1 ? "" : "s"} need a measured capture, no untraceable shell${exempt}`,
  };
}

function readLcovBasis(lcovPath) {
  try {
    return { da: parseLcovDA(readFileSync(lcovPath, "utf8")), readable: true };
  } catch {
    return { da: new Map(), readable: false };
  }
}

function foreignBasisInTree({ root, head, da, judged }) {
  const listed = gitOut(root, head === null ? ["ls-files", "-c"] : ["ls-tree", "-r", "--name-only", head]);
  const tracked = new Set(listed.split("\n").map((p) => p.replace(/\\/g, "/")));
  const foreignPaths = [...da.keys()].filter((path) => !tracked.has(path));
  const foreignContent = [...judged].map(([path, entry]) => foreignContentOf({ root, head, path, entry, counts: da.get(path) })).filter(Boolean);
  return { foreignPaths, foreignContent };
}

function allowedSpanOf({ root, head, path, twins = [] }) {
  let allowed = worktreeOrTreeLineCount(root, path, head);
  for (const twin of twins) {
    allowed = Math.max(allowed, worktreeOrTreeLineCount(root, twin, head));
  }
  return allowed;
}

function foreignContentOf({ root, head, path, entry, counts }) {
  if (!counts || counts.size === 0) return null;
  const allowed = allowedSpanOf({ root, head, path, twins: entry.twinPaths ?? [] });
  if (allowed === 0) return null;
  const maxDa = Math.max(...counts.keys());
  if (maxDa <= allowed) return null;
  return `${path} (measured to line ${maxDa}, the judged tree's file has ${allowed})`;
}

function worktreeOrTreeLineCount(root, rel, head) {
  const texts = lineTexts(root, rel, head);
  if (texts.length === 0) return 0;
  return texts[texts.length - 1] === "" ? texts.length - 1 : texts.length;
}

function foreignBasisVerdict({ foreignPaths, foreignContent, treeish }) {
  const named = [
    foreignPaths.length > 0 ? `SF path${foreignPaths.length === 1 ? "" : "s"} absent from the judged tree: ${foreignPaths.join(", ")}` : null,
    foreignContent.length > 0 ? `measured span${foreignContent.length === 1 ? "" : "s"} beyond the judged tree's own file: ${foreignContent.join("; ")}` : null,
  ]
    .filter(Boolean)
    .join("; ");
  return {
    verdict: "refuse",
    kind: "unmeasured",
    missingCapture: false,
    lines: [],
    unmeasuredFiles: [],
    foreignPaths,
    foreignContent,
    shellFiles: [],
    exemptShell: [],
    repair:
      `the capture record is not the judged tree's own (${named}) — the #663 key-verify refuses to score a basis grown over a different tree or worktree. ` +
      `Re-run bin/afk.sh's end-of-run sync so the whole-tree gate produces a fresh capture for the judged tree in its own throwaway worktree; ` +
      `capture repros must run in a throwaway worktree with a scratch key, never at the host-tree root.`,
    detail: `foreign capture basis against ${treeish}`,
  };
}

export function scoreDiffCoverage({ root, base, head = null, lcovPath }) {
  const basis = readLcovBasis(lcovPath);
  const diffLines = addedLinesByFile({ root, base, head });
  const skipped = { nonCandidates: 0, outOfScope: 0, twinsRemapped: 0, exemptShell: 0 };
  const { judged, shellFiles, exemptShell } = judgeDiffPaths(diffLines, twinMapFromTreeish(root, head), skipped);
  if (judged.size === 0 && shellFiles.length === 0) return emptyDiffVerdict(skipped, basis.readable, lcovPath, exemptShell);
  if (shellFiles.length > 0) return untraceableVerdict(shellFiles);
  if (!basis.readable) return noCaptureVerdict(lcovPath);
  const foreign = foreignBasisInTree({ root, head, da: basis.da, judged });
  if (foreign.foreignPaths.length > 0 || foreign.foreignContent.length > 0) {
    return foreignBasisVerdict({ foreignPaths: foreign.foreignPaths, foreignContent: foreign.foreignContent, treeish: head ?? "the working tree" });
  }
  const { uncovered, unmeasuredFiles, judgedCandidates } = candidateAndUncovered({ root, head, judged, da: basis.da, skipped });
  if (unmeasuredFiles.length > 0) return unmeasuredVerdict(unmeasuredFiles);
  if (uncovered.length > 0) return uncoveredVerdict(uncovered);
  return passVerdict({ judgedSize: judged.size, judgedCandidates, skipped, lcovPath, exemptShell });
}

/**
 * The advisory pre-flight (ADR-0061): classify the diff's paths and answer
 * "would this landing refuse for want of a tracer?" without a capture, so the
 * human can route the work before a night is spent on it. It is advisory —
 * it cannot see files the session has not written yet.
 */
export function scopeCheck({ root, base, head = null }) {
  const diffLines = addedLinesByFile({ root, base, head });
  const skipped = { nonCandidates: 0, outOfScope: 0, twinsRemapped: 0, exemptShell: 0 };
  const { judged, shellFiles, exemptShell } = judgeDiffPaths(diffLines, twinMapFromTreeish(root, head), skipped);
  return scopeCheckVerdict({ shellFiles, exemptShell, judged: { files: judged.size, lines: 0 } });
}

function cliFlags(argv) {
  const get = (flag) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  return {
    root: get("--root"),
    base: get("--base"),
    head: get("--head") ?? null,
    lcov: get("--lcov"),
    json: get("--json"),
    scopeCheck: argv.includes("--scope-check"),
  };
}

function writeVerdictFile(jsonPath, verdict) {
  try {
    mkdirSync(resolve(jsonPath, ".."), { recursive: true });
    writeFileSync(jsonPath, JSON.stringify(verdict, null, 2) + "\n");
  } catch (e) {
    fail(`cannot write --json ${jsonPath}: ${e?.message ?? e}`);
  }
}

function cliVerdict({ root, base, head, lcovArg, scopeOnly }) {
  if (scopeOnly) return scopeCheck({ root, base, head });
  return scoreDiffCoverage({ root, base, head, lcovPath: isAbsolute(lcovArg) ? lcovArg : resolve(root, lcovArg) });
}

export function runCli(argv) {
  const { root: rootArg, base, head, lcov: lcovArg, json: jsonPath, scopeCheck: scopeOnly } = cliFlags(argv);
  if (!rootArg || !base || (!scopeOnly && !lcovArg)) {
    console.error(usage());
    process.exit(2);
  }
  const root = resolve(rootArg);
  const verdict = cliVerdict({ root, base, head, lcovArg, scopeOnly });
  if (jsonPath) writeVerdictFile(jsonPath, verdict);
  console.log(JSON.stringify(verdict, null, 2));
  if (verdict.verdict === "pass") {
    console.error(`diffcov: pass — ${verdict.detail}`);
    process.exit(0);
  }
  console.error(`diffcov: refuse (${verdict.kind}) — ${verdict.detail}`);
  console.error(`diffcov: repair — ${verdict.repair}`);
  console.error(
    `diffcov: re-run — node ${fileURLToPath(import.meta.url)} ${scopeOnly ? "--scope-check " : ""}--root <repo> --base <base> [--head <tree>]${scopeOnly ? "" : " --lcov <js-lcov.info>"} [--json <out>]`,
  );
  process.exit(1);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli(process.argv.slice(2));
}
