import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

const BASELINE = ".zanity-baseline.json";

function git(args) {
  const r = spawnSync("git", args, { encoding: "utf8", maxBuffer: 1 << 28 });
  return { ok: r.status === 0, out: r.stdout || "" };
}

function parseArgs(argv) {
  const o = { base: "origin/main", head: "HEAD", strict: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--base") o.base = argv[++i];
    else if (argv[i] === "--head") o.head = argv[++i];
    else if (argv[i] === "--strict") o.strict = true;
  }
  return o;
}

function entries(text) {
  const data = JSON.parse(text);
  if (!data || !Array.isArray(data.findings)) throw new Error("no findings array");
  return data.findings;
}

function renames(mergeBase) {
  const out = new Map();
  const r = git(["diff", "-M", "--name-status", mergeBase, "--"]);
  for (const line of r.out.split("\n")) {
    const cols = line.split("\t");
    if (cols[0].startsWith("R") && cols.length === 3) out.set(cols[2], cols[1]);
  }
  return out;
}

function countBy(list) {
  const m = new Map();
  for (const e of list) m.set(e.rule, (m.get(e.rule) || 0) + 1);
  return m;
}

function judgeRenames(added, removed, moves) {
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
  process.stderr.write(`zanity-ratchet: ${refused.length} baseline entr${refused.length === 1 ? "y" : "ies"} absent from the merge-base baseline and not covered by a rename:\n`);
  for (const e of refused.slice(0, 40)) process.stderr.write(`  ${e.path}:${e.line} ${e.rule} ${e.id}\n`);
  process.stderr.write("the baseline may only shrink: fix the finding instead of baselining it\n");
}

function main() {
  const o = parseArgs(process.argv.slice(2));
  const mb = git(["merge-base", o.base, o.head]);
  if (!mb.ok) {
    process.stderr.write(`zanity-ratchet: no merge-base of ${o.base} and ${o.head}\n`);
    return o.strict ? 1 : 0;
  }
  const mergeBase = mb.out.trim();
  const baseText = git(["show", `${mergeBase}:${BASELINE}`]);
  if (!baseText.ok) {
    process.stdout.write("zanity-ratchet: the merge-base carries no baseline, so this range introduces it\n");
    return 0;
  }
  if (!existsSync(BASELINE)) {
    process.stderr.write(`zanity-ratchet: ${BASELINE} is missing\n`);
    return 1;
  }
  let before;
  let after;
  try {
    before = entries(baseText.out);
    after = entries(readFileSync(BASELINE, "utf8"));
  } catch (err) {
    process.stderr.write(`zanity-ratchet: unreadable baseline: ${err.message}\n`);
    return 1;
  }
  const beforeIds = new Set(before.map((e) => e.id));
  const afterIds = new Set(after.map((e) => e.id));
  const added = after.filter((e) => !beforeIds.has(e.id));
  const removed = before.filter((e) => !afterIds.has(e.id));
  const refused = judgeRenames(added, removed, renames(mergeBase));
  if (refused.length > 0) {
    report(refused);
    return 1;
  }
  process.stdout.write(`zanity-ratchet: ${after.length} entries, ${added.length} added under renames, ${removed.length} removed against ${mergeBase.slice(0, 8)}\n`);
  return 0;
}

process.exitCode = main();
