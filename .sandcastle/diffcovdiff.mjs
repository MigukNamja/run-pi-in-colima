import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MJS_RE } from "./diffcovscope.mjs";

export function fail(msg, code = 2) {
  console.error(msg);
  process.exit(code);
}

export function gitOut(root, args) {
  const r = spawnSync("git", ["-C", root, "-c", "core.quotepath=off", ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) fail(`git ${args[0]} failed: ${String(r.stderr || r.stdout || "").trim()}`);
  return r.stdout;
}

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

function applyHeader(state, raw) {
  if (raw.startsWith("diff --git ")) state.path = null;
  else if (raw.startsWith("+++ ")) state.path = diffNewPath(raw);
  else if (raw.startsWith("@@ ")) state.newLine = state.path ? hunkNewStart(raw) : -1;
  else return false;
  return true;
}

function applyAdded(state, byFile, raw) {
  if (state.newLine < 0 || !raw.startsWith("+")) return;
  if (state.path) recordAddedLine(byFile, state.path, state.newLine);
  state.newLine += 1;
}

export function addedLinesByFile({ root, base, head = null }) {
  const out = gitOut(root, ["diff", "-U0", "--no-renames", base, ...(head === null ? [] : [head])]);
  const byFile = new Map();
  const state = { path: null, newLine: -1 };
  for (const raw of out.split("\n")) {
    if (!applyHeader(state, raw)) applyAdded(state, byFile, raw);
  }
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
  return map;
}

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

export function lineTexts(root, rel, head) {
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
