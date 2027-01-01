import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

const BASELINE = ".zanity-baseline.json";
const TOOLS = "vito/cezar/lib/tools.list";

import { spawnGit } from "./gateexec.mjs";

function parseArgs(argv) {
  assert(Array.isArray(argv), `parseArgs reads ${typeof argv} off the command line, and the flag walk throws on a non-array before the first flag is read`);
  const o = { base: "origin/main", head: "HEAD", strict: false, staged: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--base") o.base = argv[++i];
    else if (argv[i] === "--head") o.head = argv[++i];
    else if (argv[i] === "--strict") o.strict = true;
    else if (argv[i] === "--staged") o.staged = true;
  }
  assert(typeof o.staged === "boolean", `parseArgs read ${JSON.stringify(o.staged)} as --staged, and anything but a boolean leaves the ratchet unable to say which tree it judged`);
  assert(typeof o.base === "string" && o.base !== "", `parseArgs read ${JSON.stringify(o.base)} as --base, and merge-base on a missing value resolves to nothing, so the ratchet would compare against no ref at all`);
  assert(typeof o.head === "string" && o.head !== "", `parseArgs read ${JSON.stringify(o.head)} as --head, and a tip that is missing reads as no range to compare, which refuses every push under --strict`);
  return o;
}

function entries(text) {
  assert(typeof text === "string", `entries reads ${typeof text} as the baseline file's text, and JSON.parse of a non-string throws a SyntaxError that names neither the baseline nor the ratchet`);
  const data = JSON.parse(text);
  if (!data || !Array.isArray(data.findings)) throw new Error("no findings array");
  assert(data.findings.every((e) => e !== null && typeof e === "object" && typeof e.id === "string" && typeof e.rule === "string"), `the baseline holds ${data.findings.filter((e) => e === null || typeof e !== "object" || typeof e.id !== "string" || typeof e.rule !== "string")} among its findings, and the ratchet compares by id and tallies by rule where an entry missing one reads as a ghost`);
  return data.findings;
}

function judgedBaseline(staged) {
  assert(typeof staged === "boolean", `judgedBaseline reads ${JSON.stringify(staged)} as the staged flag, and a value that is neither selects no tree at all, so the ratchet would compare a baseline against nothing`);
  const tree = staged ? "the index" : "the work tree";
  if (!staged) {
    const worktree = readFileSync(BASELINE, "utf8");
    assert(worktree !== "", `${tree} handed the ratchet an empty ${BASELINE}, and an empty baseline reads as every finding resolved, so the ratchet would report the whole inherited backlog cleared`);
    return worktree;
  }
  const r = spawnGit(["show", `:${BASELINE}`], { maxBuffer: 1 << 28 });
  assert(r.status === 0, `the index carries no ${BASELINE}, so the tree being judged has no baseline to compare against`);
  assert((r.stdout ?? "") !== "", `${tree} handed the ratchet an empty ${BASELINE}, and an empty baseline reads as every finding resolved, so the ratchet would report the whole inherited backlog cleared`);
  return r.stdout;
}

function renames(mergeBase, staged) {
  assert(typeof mergeBase === "string" && mergeBase !== "", `renames diffs ${JSON.stringify(mergeBase)} against the worktree, and git diff on an empty ref compares against the index rather than the merge-base the ratchet named`);
  assert(typeof staged === "boolean", `renames reads ${JSON.stringify(staged)} as the staged flag, and a diff without --cached weighs the worktree, where an unstaged edit is not part of what the ratchet is judging`);
  const out = new Map();
  const r = spawnGit(staged ? ["diff", "-M", "--cached", "--name-status", mergeBase, "--"] : ["diff", "-M", "--name-status", mergeBase, "--"], { maxBuffer: 1 << 28 });
  assert(r.status === 0, `git diff -M against ${mergeBase} failed, and an empty rename map makes every moved baseline entry read as an addition the ratchet refuses`);
  for (const line of (r.stdout ?? "").split("\n")) {
    const cols = line.split("\t");
    if (cols[0].startsWith("R") && cols.length === 3) out.set(cols[2], cols[1]);
  }
  return out;
}

function countBy(list) {
  assert(Array.isArray(list), `countBy tallies the rule of each entry in ${typeof list}, and the for-of throws on a non-list before one count lands`);
  const m = new Map();
  for (const e of list) m.set(e.rule, (m.get(e.rule) || 0) + 1);
  assert([...m.keys()].every((rule) => typeof rule === "string" && rule !== ""), `countBy keyed the tally on ${[...m.keys()].filter((rule) => typeof rule !== "string" || rule === "")}, and an entry counted under a key judgeRenames never looks up covers nothing`);
  return m;
}

function zanityVersion(text) {
  assert(text === null || text === undefined || typeof text === "string", `zanityVersion reads ${typeof text} as the tools.list text, and a non-text value would make split throw before the zanity row is found`);
  const line = String(text ?? "").split("\n").find((l) => l.startsWith("zanity|binary|"));
  const version = line === undefined ? "" : line.split("|")[2] ?? "";
  assert(typeof version === "string", `zanityVersion answered ${typeof version} for the zanity row's version, and a non-string version would read as a bump for any pair of rows`);
  return version;
}

function toolsVersion(staged) {
  assert(typeof staged === "boolean", `toolsVersion reads ${typeof staged} as the staged flag, and a non-boolean would pick the wrong tree to read the zanity row from`);
  let version = "";
  if (staged) {
    const r = spawnGit(["show", `:${TOOLS}`], { maxBuffer: 1 << 28 });
    if (r.status === 0) version = zanityVersion(r.stdout);
  } else if (existsSync(TOOLS)) {
    version = zanityVersion(readFileSync(TOOLS, "utf8"));
  }
  assert(typeof version === "string", `toolsVersion answered ${typeof version} for the judged tree's zanity version, and a non-string would read as a bump for any pair`);
  return version;
}

function pinBumped(mergeBase, staged) {
  assert(typeof mergeBase === "string" && mergeBase !== "", `pinBumped diffs the zanity row against ${JSON.stringify(mergeBase)}, and a missing merge-base would read the judged row as a bump for every range`);
  const base = spawnGit(["show", `${mergeBase}:${TOOLS}`], { maxBuffer: 1 << 28 });
  const bumped = zanityVersion(base.status === 0 ? base.stdout : "") !== toolsVersion(staged);
  assert(typeof bumped === "boolean", `pinBumped answered ${typeof bumped} for the pin-bump decision, and a non-boolean would exempt growth for every range`);
  return bumped;
}

function judgeGrowth(added, removed, mergeBase, staged) {
  assert(Array.isArray(added), `judgeGrowth weighs ${typeof added} as the entries added since the merge-base, and the filter and for-of throw on a non-list before the exemption is decided`);
  assert(Array.isArray(removed), `judgeGrowth weighs ${typeof removed} as the entries removed since the merge-base, and a non-list would make the renames tally read as nothing`);
  if (pinBumped(mergeBase, staged)) {
    return { refused: [], addedHow: "added under the zanity pin-bump exemption" };
  }
  return { refused: judgeRenames(added, removed, renames(mergeBase, staged)), addedHow: "added under renames" };
}

function judgeRenames(added, removed, moves) {
  assert(Array.isArray(added), `judgeRenames weighs ${typeof added} as the entries added since the merge-base, and the for-of throws on a non-list before one is judged`);
  assert(moves instanceof Map, `judgeRenames reads the renames as ${moves === null ? "null" : typeof moves}, and moves.has on anything but a Map throws before the first entry is weighed`);
  const refused = [];
  const byDest = new Map();
  for (const e of added) {
    if (!moves.has(e.path)) { refused.push(e); continue; }
    if (!byDest.has(e.path)) byDest.set(e.path, []);
    byDest.get(e.path).push(e);
  }
  for (const [dest, list] of byDest) {
    const have = countBy(removed.filter((e) => e.path === moves.get(dest)));
    const used = new Map();
    for (const e of list) {
      const n = (used.get(e.rule) || 0) + 1;
      used.set(e.rule, n);
      if (n > (have.get(e.rule) || 0)) refused.push(e);
    }
  }
  return refused;
}

function report(refused) {
  assert(Array.isArray(refused), `report prints ${typeof refused} as the entries the ratchet refuses, and .length, .slice and the for-of all read it as a list`);
  assert(refused.every((e) => e !== null && typeof e === "object" && typeof e.rule === "string" && typeof e.path === "string"), `report prints the path, rule and id of each refused entry, and an entry missing one writes "undefined" where a human reads a finding to fix`);
  process.stderr.write(`zanity-ratchet: ${refused.length} baseline entr${refused.length === 1 ? "y" : "ies"} absent from the merge-base baseline and not covered by a rename:\n`);
  for (const e of refused.slice(0, 40)) process.stderr.write(`  ${e.path}:${e.line} ${e.rule} ${e.id}\n`);
  process.stderr.write("the baseline may only shrink: fix the finding instead of baselining it\n");
}

function main() {
  const o = parseArgs(process.argv.slice(2));
  const mb = spawnGit(["merge-base", o.base, o.head], { maxBuffer: 1 << 28 });
  if (mb.status !== 0) {
    process.stderr.write(`zanity-ratchet: no merge-base of ${o.base} and ${o.head}\n`);
    return o.strict ? 1 : 0;
  }
  const mergeBase = (mb.stdout ?? "").trim();
  assert(/^[0-9a-f]{40}$/.test(mergeBase), `the merge-base of ${o.base} and ${o.head} read as ${JSON.stringify(mergeBase)}, and git show ref:baseline on anything but a full commit hash reads the index or another tree rather than the merge-base the ratchet compares`);
  const baseText = spawnGit(["show", `${mergeBase}:${BASELINE}`], { maxBuffer: 1 << 28 });
  if (baseText.status !== 0) {
    process.stdout.write("zanity-ratchet: the merge-base carries no baseline, so this range introduces it\n");
    return 0;
  }
  if (!o.staged && !existsSync(BASELINE)) {
    process.stderr.write(`zanity-ratchet: ${BASELINE} is missing\n`);
    return 1;
  }
  let before;
  let after;
  try {
    before = entries(baseText.stdout ?? "");
    after = entries(judgedBaseline(o.staged));
  } catch (err) {
    process.stderr.write(`zanity-ratchet: unreadable baseline: ${err.message}\n`);
    return 1;
  }
  const beforeIds = new Set(before.map((e) => e.id));
  const afterIds = new Set(after.map((e) => e.id));
  const added = after.filter((e) => !beforeIds.has(e.id));
  const removed = before.filter((e) => !afterIds.has(e.id));
  const growth = judgeGrowth(added, removed, mergeBase, o.staged);
  assert(Array.isArray(growth.refused), `judgeGrowth answered ${typeof growth.refused} as the entries the range refuses, and report reads .length and .slice off it where a non-list writes a header of undefined and exits 1 on a baseline the range only shrank`);
  if (growth.refused.length > 0) {
    report(growth.refused);
    return 1;
  }
  process.stdout.write(`zanity-ratchet: ${after.length} entries, ${added.length} ${growth.addedHow}, ${removed.length} removed against ${mergeBase.slice(0, 8)}\n`);
  return 0;
}

process.exitCode = main();
