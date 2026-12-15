import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cyclicEdges } from "./scc.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const DIR_REL = ".github/scripts/depgraph";
const BASELINE_REL = `${DIR_REL}/baseline.json`;
const REBASELINE = `node ${DIR_REL}/depgraph.mjs --rebaseline`;
const key = (edge) => {
  assert(Array.isArray(edge) && edge.length === 2, `key renders the edge ${JSON.stringify(edge)}, and judgeGraph reads it out of ${BASELINE_REL}, whose entries an editor can leave as anything`);
  assert(typeof edge[0] === "string" && typeof edge[1] === "string", `key rendered ${JSON.stringify(edge)} as a pair of module paths, and a side that is not a string prints as an object in the refusal that tells a human which import to break`);
  return `${edge[0]} -> ${edge[1]}`;
};
const isGone = (edge, alive) => {
  assert(Array.isArray(edge) && edge.length === 2, `isGone tests the baseline entry ${JSON.stringify(edge)}, which judgeGraph reads out of ${BASELINE_REL}, against the modules still on disk`);
  assert(alive instanceof Set, `isGone tested ${JSON.stringify(edge)} against ${typeof alive}, and only a set of tracked module paths answers whether a baseline entry names a deleted module`);
  return !alive.has(edge[0]) || !alive.has(edge[1]);
};

function git(root, args) {
  assert(typeof root === "string" && root.length > 0, `git runs ${JSON.stringify(args)} in ${JSON.stringify(root)}, and every caller resolves that directory first — a blank cwd runs the command in the process's own directory and reads another tree's files`);
  assert(Array.isArray(args) && args.length > 0 && args.every((a) => typeof a === "string"), `git was handed ${JSON.stringify(args)}, and spawnSync passes each element to the process as-is — a non-string in it is not a git argument`);
  return spawnSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 });
}

export function trackedModules(root) {
  assert(typeof root === "string" && root.length > 0, `trackedModules lists the modules under ${JSON.stringify(root)}, and run() resolves that root before it asks — a blank one lists the process's own directory`);
  const r = git(root, ["ls-files", "-z", "--", "*.mjs", "*.cjs", "*.ts"]);
  if (r.status !== 0) throw new Error(`git ls-files failed: ${r.stderr}`);
  const files = r.stdout.split("\0").filter((f) => f && existsSync(join(root, f)));
  assert(files.length > 0, `git ls-files in ${JSON.stringify(root)} named ${files.length} modules that exist, and a gate that saw none reports the tree clean without reading a single import`);
  return files;
}

export function cruise(root, files) {
  const bin = join(root, "node_modules", ".bin", "depcruise");
  assert(existsSync(bin), `cruise runs ${JSON.stringify(bin)}, and run() refuses with exit 3 before it comes here when the worktree was never provisioned`);
  assert(Array.isArray(files) && files.length > 0, `cruise handed depcruise ${JSON.stringify(files)} tracked modules, and a walk over none of them reports the tree clean without reading an import`);
  const config = join(root, DIR_REL, "depcruise.config.cjs");
  const r = spawnSync(bin, ["--config", config, "--no-cache", "-T", "json", ...files], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 1 << 29,
  });
  try {
    return JSON.parse(r.stdout);
  } catch {
    throw new Error(`depcruise produced no JSON (exit ${r.status}): ${(r.stderr || "").split("\n").slice(-5).join(" ")}`);
  }
}

export function graphEdges(report, files) {
  assert(Array.isArray(report?.modules), `graphEdges walks the ${typeof report?.modules} depcruise reported, and that report is the one input this gate does not produce — a missing module list would read as a tree with no cycles`);
  assert(Array.isArray(files) && files.length > 0, `graphEdges kept the dependencies of ${JSON.stringify(files.length)} tracked modules, and a dependency outside that set is dropped on purpose — an empty set drops every edge in the tree`);
  const tracked = new Set(files);
  const edges = [];
  for (const m of report.modules) {
    if (!tracked.has(m.source)) continue;
    for (const d of m.dependencies) if (tracked.has(d.resolved)) edges.push([m.source, d.resolved]);
  }
  return edges;
}

export function readBaseline(root) {
  assert(typeof root === "string" && root.length > 0, `readBaseline reads ${BASELINE_REL} under ${JSON.stringify(root)}, and judgeGraph maps over whatever comes back — a blank root reads a baseline from the process's own directory`);
  const file = join(root, BASELINE_REL);
  if (!existsSync(file)) return [];
  const saved = JSON.parse(readFileSync(file, "utf8"));
  assert(Array.isArray(saved?.edges), `readBaseline took ${JSON.stringify(saved?.edges)} out of ${BASELINE_REL} as the baselined cycles, and judgeGraph maps over them — anything else refuses every run instead of reading as an empty baseline`);
  return saved.edges;
}

export function mainBaseline(root) {
  assert(typeof root === "string" && root.length > 0, `mainBaseline reads ${BASELINE_REL} out of main under ${JSON.stringify(root)}, and growth counts main's entries against this branch's — a blank root asks a different tree what it baselined`);
  for (const ref of [process.env.DEPGRAPH_BASE_REF, "main", "origin/main"].filter(Boolean)) {
    const r = git(root, ["show", `${ref}:${BASELINE_REL}`]);
    if (r.status === 0) {
      const saved = JSON.parse(r.stdout);
      assert(Array.isArray(saved?.edges), `mainBaseline read ${JSON.stringify(saved?.edges)} out of ${ref}'s ${BASELINE_REL}, and growth counts the entries main had — a baseline it cannot count reports every entry this branch keeps as grown`);
      return saved.edges;
    }
    if (git(root, ["rev-parse", "--verify", "-q", `${ref}^{commit}`]).status === 0) return null;
  }
  process.stderr.write("depgraph: warning — no main ref resolves, so the never-grows check against main was skipped\n");
  return null;
}

export function judgeGraph({ current, baseline, tracked, main }) {
  assert(Array.isArray(current) && Array.isArray(baseline), `judgeGraph compared ${JSON.stringify(current)} against the ${JSON.stringify(baseline)} in ${BASELINE_REL}, and both halves are mapped over — a side that is not a list refuses the run instead of reporting a cycle`);
  assert(Array.isArray(tracked), `judgeGraph read ${JSON.stringify(tracked)} as the modules still on disk, and it is what separates a deleted module from a stale baseline entry — anything else calls every removed edge stale`);
  const problems = [];
  const have = new Set(current.map(key));
  const kept = new Set(baseline.map(key));
  const alive = new Set(tracked);
  for (const e of current) {
    if (!kept.has(key(e))) problems.push(`new import cycle edge: ${key(e)} — break the cycle; the baseline never grows`);
  }
  for (const e of baseline) {
    if (have.has(key(e))) continue;
    const gone = isGone(e, alive);
    problems.push(
      gone
        ? `baseline entry names a module that is no longer tracked (renamed or deleted): ${key(e)} — rename or delete the entry and run \`${REBASELINE}\``
        : `stale baseline entry, the edge no longer exists: ${key(e)} — delete it from ${BASELINE_REL} in the same change as the fix`,
    );
  }
  if (main) problems.push(...growth({ baseline, main, alive }));
  return { problems };
}

function growth({ baseline, main, alive }) {
  assert(Array.isArray(baseline) && Array.isArray(main), `growth counted ${JSON.stringify(baseline)} against main's ${JSON.stringify(main)}, and the difference is what the never-grows check reports — a side that is not a list reports the whole baseline as grown`);
  assert(alive instanceof Set, `growth tested main's vacated entries against ${typeof alive}, and only the set of tracked modules tells a deleted module from one whose edge merely disappeared`);
  const had = new Set(main.map(key));
  const now = new Set(baseline.map(key));
  const added = baseline.filter((e) => !had.has(key(e)));
  const vacated = main.filter((e) => !now.has(key(e)) && isGone(e, alive));
  if (added.length <= vacated.length) return [];
  return added.slice(vacated.length).map((e) => `baseline grew: ${key(e)} is not in main's baseline — the baseline only shrinks`);
}

function run(root, argv) {
  assert(typeof root === "string" && root.length > 0, `run judges the tree at ${JSON.stringify(root)}, which the entry point resolves from DEPGRAPH_ROOT — a blank one judges the process's own directory`);
  assert(Array.isArray(argv), `run read ${JSON.stringify(argv)} as the arguments after the script, and it looks for --rebaseline in them — anything else writes the baseline on a plain run`);
  if (!existsSync(join(root, "node_modules", ".bin", "depcruise"))) {
    process.stderr.write("depgraph: node_modules/.bin/depcruise is absent — the worktree was meant to be provisioned by `bash bin/lib/worktreeprovision.sh`, run it; install only when this ticket changes package-lock.json; the gate never fetches\n");
    return 3;
  }
  const files = trackedModules(root);
  const current = cyclicEdges(graphEdges(cruise(root, files), files));
  if (argv.includes("--rebaseline")) {
    writeFileSync(join(root, BASELINE_REL), `{"edges": [\n${current.map((e) => JSON.stringify(e)).join(",\n")}\n]}\n`);
    process.stdout.write(`depgraph: wrote ${current.length} cyclic edges to ${BASELINE_REL}\n`);
    return 0;
  }
  const { problems } = judgeGraph({ current, baseline: readBaseline(root), tracked: files, main: mainBaseline(root) });
  if (problems.length === 0) {
    process.stdout.write(`depgraph: ok — ${current.length} baselined cyclic edges, none new\n`);
    return 0;
  }
  process.stderr.write(`${problems.join("\n")}\ndepgraph: refused (${problems.length})\n`);
  return 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let code;
  try {
    const root = process.env.DEPGRAPH_ROOT ?? resolve(HERE, "..", "..", "..");
    code = run(root, process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`depgraph: ${err.message}\n`);
    code = 1;
  }
  process.exit(code);
}