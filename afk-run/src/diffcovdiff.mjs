import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MJS_RE } from "./diffcovscope.mjs";

const SF_PREFIX_RE = /^SF:/;

export function fail(msg, code = 2) {
  assert(typeof msg === "string" && msg !== "", `the refusal ${JSON.stringify(msg)} names what stopped the run`);
  assert(Number.isInteger(code) && code > 0, `the refusal leaves the status ${JSON.stringify(code)}; a caller reads it, not a crash`);
  console.error(msg);
  process.exit(code);
}

export function gitOut(root, args) {
  assert(typeof root === "string" && root !== "", `git ran under the root ${JSON.stringify(root)}; it names the tree the command reads`);
  assert(Array.isArray(args) && args.length > 0, `git ran ${JSON.stringify(args)}; a git call carries at least a subcommand`);
  const r = spawnSync("git", ["-C", root, "-c", "core.quotepath=off", ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) fail(`git ${args[0]} failed: ${String(r.stderr || r.stdout || "").trim()}`);
  assert(typeof r.stdout === "string", `git ${args[0]} rode back ${JSON.stringify(r.stdout)}; its stdout arrives as text`);
  return r.stdout;
}

function diffNewPath(raw) {
  assert(raw.startsWith("+++ "), `the new path was read from the diff line ${JSON.stringify(raw)}; it is a +++ line naming the file the diff writes`);
  const p = raw.slice(4).trim();
  const out = p === "/dev/null" ? null : p.replace(/^b\//, "");
  assert((out === null) === (p === "/dev/null"), `the diff line ${JSON.stringify(raw)} resolved to the new path ${JSON.stringify(out)}; only the null device means the diff names no new path`);
  return out;
}

function recordAddedLine(byFile, path, newLine) {
  assert(byFile instanceof Map, `the added line ${newLine} was recorded for ${JSON.stringify(path)}; the added lines are grouped under a path`);
  assert(Number.isInteger(newLine) && newLine >= 0, `the path ${JSON.stringify(path)} gained the added line ${JSON.stringify(newLine)}; a diff line number counts from zero`);
  let set = byFile.get(path);
  if (!set) byFile.set(path, (set = new Set()));
  set.add(newLine);
}

function hunkNewStart(raw) {
  const m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(raw);
  const start = m ? Number.parseInt(m[1], 10) : -1;
  assert(raw.startsWith("@@ "), `the hunk header ${JSON.stringify(raw)} opened the new side at line ${JSON.stringify(start)}`);
  assert(Number.isInteger(start) && start >= -1, `the hunk header ${JSON.stringify(raw)} resolved its new start to the line ${JSON.stringify(start)}`);
  return start;
}

function applyHeader(state, raw) {
  assert(state.path === null || typeof state.path === "string", `the diff line ${JSON.stringify(raw)} was applied over the path ${JSON.stringify(state.path)}; it is a path or cleared`);
  assert(Number.isInteger(state.newLine), `the diff line ${JSON.stringify(raw)} was applied at the new line ${JSON.stringify(state.newLine)}`);
  if (raw.startsWith("diff --git ")) state.path = null;
  else if (raw.startsWith("+++ ")) state.path = diffNewPath(raw);
  else if (raw.startsWith("@@ ")) state.newLine = state.path ? hunkNewStart(raw) : -1;
  else return false;
  return true;
}

function applyAdded(state, byFile, raw) {
  assert(Number.isInteger(state.newLine) && byFile instanceof Map, `the line ${JSON.stringify(raw)} was counted from the new line ${JSON.stringify(state.newLine)} against ${byFile.size} recorded files`);
  assert(state.path === null || typeof state.path === "string", `the line ${JSON.stringify(raw)} was applied under the path ${JSON.stringify(state.path)}`);
  if (state.newLine < 0 || !raw.startsWith("+")) return;
  if (state.path) recordAddedLine(byFile, state.path, state.newLine);
  state.newLine += 1;
}

export function addedLinesByFile({ root, base, head = null }) {
  assert(typeof root === "string" && root !== "", `the added lines were diffed under the root ${JSON.stringify(root)}`);
  assert(typeof base === "string" && base !== "", `the added lines were diffed from ${JSON.stringify(base)}`);
  const out = gitOut(root, ["diff", "-U0", "--no-renames", base, ...(head === null ? [] : [head])]);
  const byFile = new Map();
  const state = { path: null, newLine: -1 };
  for (const raw of out.split("\n")) {
    if (!applyHeader(state, raw)) applyAdded(state, byFile, raw);
  }
  assert(byFile instanceof Map, `the diff from ${JSON.stringify(base)} added lines across ${byFile.size} files`);
  return byFile;
}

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
  assert(twins.size <= paths.length, `the treeish ${JSON.stringify(head)} listed ${twins.size} twins among its ${paths.length} module paths`);
  assert(map.size <= twins.size, `the treeish ${JSON.stringify(head)} paired ${map.size} of its ${twins.size} twins; only an unambiguous twin is paired`);
  return map;
}

export function parseLcovDA(text) {
  assert(typeof text === "string", `the lcov record arrived as ${typeof text}; it is the text of the capture's .info file`);
  const map = new Map();
  let sf = null;
  let da = null;
  let records = 0;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("SF:")) {
      records += 1;
      sf = line.replace(SF_PREFIX_RE, "").trim();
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
  assert(map.size <= records, `the lcov record measured ${map.size} of its ${records} SF records`);
  return map;
}

export function lineTexts(root, rel, head) {
  assert(typeof root === "string" && root !== "", `the lines of ${JSON.stringify(rel)} were read under the root ${JSON.stringify(root)}`);
  assert(typeof rel === "string" && rel !== "", `the file ${JSON.stringify(rel)} at treeish ${JSON.stringify(head)} had its lines read`);
  if (head === null) {
    try {
      return readFileSync(join(root, rel), "utf8").split("\n");
    } catch {
      return [];
    }
  }
  const r = spawnSync("git", ["-C", root, "show", `${head}:${rel}`], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) return [];
  const texts = String(r.stdout).split("\n");
  assert(texts.length >= 1, `the treeish ${JSON.stringify(head)} read ${JSON.stringify(rel)} back as ${texts.length} lines`);
  return texts;
}
