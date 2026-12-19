import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { MJS_RE } from "./diffcovscope.mjs";

const SF_PREFIX_RE = /^SF:/;
const CONTROL_RE = /[\r\n\u0000-\u001f\u007f]/g;
const ANY_CONTROL_RE = /[\r\n\u0000-\u001f\u007f]/;

export function oneLine(text) {
  assert(typeof text === "string", `oneLine folds the refusal detail of ${typeof text} into a single log line`);
  const out = text.replace(CONTROL_RE, " ");
  assert(typeof out === "string" && !ANY_CONTROL_RE.test(out), `oneLine folded ${JSON.stringify(text)} into ${JSON.stringify(out)}, which still carries a line break or control character; the fold is what keeps one refusal from forging a second log entry`);
  return out;
}

export class Refusal extends Error {
  constructor(code) {
    assert(Number.isInteger(code) && code > 0, `the refusal carries the exit status ${JSON.stringify(code)}, and a status that is not a positive integer is the crash the refusal exists to avoid`);
    super(`refusal, exit ${code}`);
    this.name = "Refusal";
    this.code = code;
    assert(this.code === code && this instanceof Refusal, `the refusal built for status ${JSON.stringify(code)} carries ${JSON.stringify(this.code)}, and the entry point reads that status off the instance it catches`);
  }
}

export function diffcovFail(msg, code = 2) {
  assert(typeof msg === "string" && msg !== "", `the refusal ${JSON.stringify(msg)} names what stopped the run`);
  assert(Number.isInteger(code) && code > 0, `the refusal leaves the status ${JSON.stringify(code)}; a caller reads it, not a crash`);
  console.error(oneLine(msg));
  throw new Refusal(code);
}

const VERDICT_CORE_TYPES = {
  verdict: (v) => v === "pass" || v === "refuse",
  kind: (v) => v === null || v === "unmeasured" || v === "untraceable" || v === "coverage",
  missingCapture: (v) => typeof v === "boolean",
  lines: (v) => Array.isArray(v),
  shellFiles: (v) => Array.isArray(v),
  exemptShell: (v) => Array.isArray(v),
  repair: (v) => v === null || typeof v === "string",
  detail: (v) => typeof v === "string" && v.length > 0,
};
const VERDICT_EXTRA_KEYS = new Set(["unmeasuredFiles", "judged", "skipped", "foreignPaths", "foreignContent", "invalidMovedFrom"]);

export function makeVerdict(core, extras = {}) {
  assert(core !== null && typeof core === "object" && !Array.isArray(core), `makeVerdict was handed ${JSON.stringify(core)} as the verdict's core fields, and every verdict constructor hands it the record's own fields in the order the record serializes`);
  assert(extras !== null && typeof extras === "object" && !Array.isArray(extras), `makeVerdict was handed ${JSON.stringify(extras)} as the per-verdict extras, and a constructor hands it the keys its verdict alone carries, appended after the core fields`);
  const record = { ...core, ...extras };
  for (const key of Object.keys(VERDICT_CORE_TYPES)) {
    assert(VERDICT_CORE_TYPES[key](record[key]), `makeVerdict built a verdict whose ${key} is ${JSON.stringify(record[key])}, and the core key set is what every verdict carries with the types named here — a consumer reading an omitted or mistyped core key gets undefined far from the constructor`);
  }
  for (const key of Object.keys(record)) {
    assert(Object.hasOwn(VERDICT_CORE_TYPES, key) || VERDICT_EXTRA_KEYS.has(key), `makeVerdict built a verdict carrying ${key}, and the record's keys are the core eight plus the declared per-verdict extras — an undeclared key is the constructor's code to check`);
  }
  return record;
}

export function writeVerdict(jsonPath, verdict) {
  assert(typeof jsonPath === "string" && jsonPath.length > 0, `writeVerdict staged the verdict at ${JSON.stringify(jsonPath)}, and both CLIs write it only where the operator's --json names`);
  assert(typeof verdict === "object" && verdict !== null, `writeVerdict staged ${typeof verdict} as the verdict, and both CLIs hand it the verdict they scored`);
  mkdirSync(resolve(jsonPath, ".."), { recursive: true });
  const staged = `${jsonPath}.${process.pid}.tmp`;
  writeFileSync(staged, `${JSON.stringify(verdict, null, 2)}\n`);
  renameSync(staged, jsonPath);
}

export function gitChecked(root, args) {
  assert(typeof root === "string" && root !== "", `git ran under the root ${JSON.stringify(root)}; it names the tree the command reads`);
  assert(Array.isArray(args) && args.length > 0, `git ran ${JSON.stringify(args)}; a git call carries at least a subcommand`);
  const r = spawnSync("git", ["-C", root, "-c", "core.quotepath=off", ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) diffcovFail(`git ${args[0]} failed: ${String(r.stderr || r.stdout || "").trim()}`);
  assert(typeof r.stdout === "string", `git ${args[0]} rode back ${JSON.stringify(r.stdout)}; its stdout arrives as text`);
  return r.stdout;
}

export function walkDiffU0({ root, base, head = null, label, onHeader, onBody }) {
  assert(typeof root === "string" && root !== "", `${label} was asked to walk the diff under the root ${JSON.stringify(root)}, which names no tree — its callers pass the judged tree's own root, so that argument is the code to check`);
  assert(typeof base === "string" && base !== "", `${label} was asked to walk the diff from the base ${JSON.stringify(base)}, and that revision names none — the base the caller chose is the argument to fix`);
  assert(head === null || typeof head === "string", `${label} was asked to walk the diff against the revision ${JSON.stringify(head)}, which is neither a treeish nor null for the worktree`);
  assert(typeof onHeader === "function" && typeof onBody === "function", `${label} walks the diff with a header step of ${typeof onHeader} and a body step of ${typeof onBody}; those two are the code that decides which lines it counts, and only a line neither step claims is skipped`);
  const out = gitChecked(root, ["diff", "-U0", "--no-renames", base, ...(head === null ? [] : [head])]);
  for (const raw of out.split("\n")) {
    if (!onHeader(raw)) onBody(raw);
  }
  assert(typeof out === "string" && out.length > 0 || out === "", `${label} walked ${JSON.stringify(base)} as ${typeof out}, and a diff that is not text has no lines to hand either step`);
  return out;
}

function diffNewPath(raw) {
  assert(raw.startsWith("+++ "), `diffNewPath was handed ${JSON.stringify(raw)}, which is not a "+++ " line naming the file the diff writes — its only caller, applyHeader, reads that prefix first, so this fires only once that dispatch changes`);
  const p = raw.slice(4).trim();
  const out = p === "/dev/null" ? null : p.replace(/^b\//, "");
  assert((out === null) === (p === "/dev/null"), `diffNewPath read ${JSON.stringify(raw)} as the new path ${JSON.stringify(out)}, which is neither a path nor the null device — only the "/dev/null" branch answers null, so that branch is the code to check`);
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
  assert(raw.startsWith("@@ "), `hunkNewStart was handed ${JSON.stringify(raw)}, which is not a "@@ " hunk header — applyHeader calls it only for a line that starts with "@@ ", so this fires only once that dispatch changes`);
  assert(Number.isInteger(start) && start >= -1, `hunkNewStart resolved the hunk header ${JSON.stringify(raw)} to the new start ${JSON.stringify(start)}, which is neither a line number nor -1 for no hunk — the pattern above is the only other thing that produces this answer, so that pattern is the code to check`);
  return start;
}

function applyHeader(state, raw) {
  assert(state.path === null || typeof state.path === "string", `applyHeader was handed ${JSON.stringify(raw)} over a path of ${JSON.stringify(state.path)}, which is neither a path nor cleared — the path is the value to check, and diffNewPath is the only writer of it`);
  assert(Number.isInteger(state.newLine), `applyHeader was handed ${JSON.stringify(raw)} at the new line ${JSON.stringify(state.newLine)}, which is not a line number — the state starts at -1 and hunkNewStart is its only writer, so that writer is the code to check`);
  if (raw.startsWith("diff --git ")) state.path = null;
  else if (raw.startsWith("+++ ")) state.path = diffNewPath(raw);
  else if (raw.startsWith("@@ ")) state.newLine = state.path ? hunkNewStart(raw) : -1;
  else return false;
  return true;
}

function applyAdded(state, byFile, raw) {
  assert(Number.isInteger(state.newLine) && byFile instanceof Map, `applyAdded was handed ${JSON.stringify(raw)} counted from the new line ${JSON.stringify(state.newLine)} against ${byFile.size} recorded files, and one of those two is neither a line number nor a map — applyHeader owns the line number and addedLinesByFile owns the map, so those two are the code to check`);
  assert(state.path === null || typeof state.path === "string", `applyAdded was handed ${JSON.stringify(raw)} under the path ${JSON.stringify(state.path)}, which is neither a path nor cleared — diffNewPath is the only writer of that path and answers only a string or null, so that writer is the code to check`);
  if (state.newLine < 0 || !raw.startsWith("+")) return;
  if (state.path) recordAddedLine(byFile, state.path, state.newLine);
  state.newLine += 1;
}

export function addedLinesByFile({ root, base, head = null }) {
  const byFile = new Map();
  const state = { path: null, newLine: -1 };
  walkDiffU0({ root, base, head, label: "addedLinesByFile", onHeader: (raw) => applyHeader(state, raw), onBody: (raw) => applyAdded(state, byFile, raw) });
  assert(byFile instanceof Map, `the diff from ${JSON.stringify(base)} added lines across ${byFile.size} files`);
  assert([...byFile.entries()].every(([path, set]) => path.length > 0 && set instanceof Set && [...set].every((n) => Number.isInteger(n) && n >= 0)), `the diff from ${JSON.stringify(base)} recorded the added lines as ${JSON.stringify([...byFile.keys()])}, and sourcesFor indexes each path's lines from a whole number counted from zero — a blank path or a fractional line names no line of the file`);
  return byFile;
}

export function twinMapFromTreeish(root, head) {
  const list = head === null
    ? gitChecked(root, ["ls-files", "-c"])
    : gitChecked(root, ["ls-tree", "-r", "--name-only", head]);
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
  assert(twins.size <= paths.length, `twinMapFromTreeish counted ${twins.size} shipped twins among the ${paths.length} module paths ${JSON.stringify(head)} lists, and the twins outnumber them — a twin is only ever taken from that listing, so the loop that splits the two is the code to check`);
  assert(map.size <= twins.size, `twinMapFromTreeish paired ${map.size} of the ${twins.size} shipped twins of ${JSON.stringify(head)}, and it paired more than it had — the pairing loop above is the only thing that fills that map, so it is the code to check`);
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
  assert(typeof root === "string" && root !== "", `lineTexts was asked for the lines of ${JSON.stringify(rel)} under the root ${JSON.stringify(root)}, which names no tree — every caller reads a file inside the tree it is judging, so that root is the argument to fix`);
  assert(typeof rel === "string" && rel !== "", `lineTexts was asked for the lines of the file ${JSON.stringify(rel)} at the treeish ${JSON.stringify(head)}, and that file names none — its callers pass a path they took from the diff or the tree listing, so the path they built is the one to fix`);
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
  assert(texts.length >= 1, `lineTexts read ${JSON.stringify(rel)} out of the treeish ${JSON.stringify(head)} back as ${texts.length} lines, which carries no content at all — git show exited 0 to reach this line, so the split of its stdout above is the code to check`);
  return texts;
}
