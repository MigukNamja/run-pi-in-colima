import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cyclicEdges } from "./scc.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const DIR_REL = ".github/scripts/depgraph";
const BASELINE_REL = `${DIR_REL}/baseline.json`;
const REBASELINE = `node ${DIR_REL}/depgraph.mjs --rebaseline`;
const key = ([a, b]) => `${a} -> ${b}`;
const isGone = (e, alive) => !alive.has(e[0]) || !alive.has(e[1]);

function git(root, args) {
  return spawnSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 });
}

export function trackedModules(root) {
  const r = git(root, ["ls-files", "-z", "--", "*.mjs", "*.cjs", "*.ts"]);
  if (r.status !== 0) throw new Error(`git ls-files failed: ${r.stderr}`);
  return r.stdout.split("\0").filter((f) => f && existsSync(join(root, f)));
}

export function cruise(root, files) {
  const bin = join(root, "node_modules", ".bin", "depcruise");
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
  const tracked = new Set(files);
  const edges = [];
  for (const m of report.modules) {
    if (!tracked.has(m.source)) continue;
    for (const d of m.dependencies) if (tracked.has(d.resolved)) edges.push([m.source, d.resolved]);
  }
  return edges;
}

export function readBaseline(root) {
  const file = join(root, BASELINE_REL);
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).edges : [];
}

export function mainBaseline(root) {
  for (const ref of [process.env.DEPGRAPH_BASE_REF, "main", "origin/main"].filter(Boolean)) {
    const r = git(root, ["show", `${ref}:${BASELINE_REL}`]);
    if (r.status === 0) return JSON.parse(r.stdout).edges;
    if (git(root, ["rev-parse", "--verify", "-q", `${ref}^{commit}`]).status === 0) return null;
  }
  process.stderr.write("depgraph: warning — no main ref resolves, so the never-grows check against main was skipped\n");
  return null;
}

export function judge({ current, baseline, tracked, main }) {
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
  const had = new Set(main.map(key));
  const now = new Set(baseline.map(key));
  const added = baseline.filter((e) => !had.has(key(e)));
  const vacated = main.filter((e) => !now.has(key(e)) && isGone(e, alive));
  if (added.length <= vacated.length) return [];
  return added.slice(vacated.length).map((e) => `baseline grew: ${key(e)} is not in main's baseline — the baseline only shrinks`);
}

function run(root, argv) {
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
  const { problems } = judge({ current, baseline: readBaseline(root), tracked: files, main: mainBaseline(root) });
  if (problems.length === 0) {
    process.stdout.write(`depgraph: ok — ${current.length} baselined cyclic edges, none new\n`);
    return 0;
  }
  process.stderr.write(`${problems.join("\n")}\ndepgraph: refused (${problems.length})\n`);
  return 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = process.env.DEPGRAPH_ROOT ?? resolve(HERE, "..", "..", "..");
  let code;
  try {
    code = run(root, process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`depgraph: ${err.message}\n`);
    code = 1;
  }
  process.exit(code);
}
