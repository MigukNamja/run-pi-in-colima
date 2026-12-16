import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const REPO = resolve(import.meta.dirname, "..", "..");
const SCANNER = resolve(REPO, "scanners", "src", "graphscan.py"), SCANNER_LIB = resolve(REPO, "scanners", "src", "graphscanlib");
const BASELINE = resolve(REPO, ".complexity-baseline.json");
const FIXTURES = resolve(import.meta.dirname, "..", "..", "harness", "fixtures", "graphscan");

function runScanner(args) {
  if (!existsSync(SCANNER_LIB)) throw new Error("scanners/src/graphscanlib is gone — the entry's topic modules must stay importable (libcoveragemap row pins this path)");
  return spawnSync("python3", [SCANNER, ...args], { cwd: REPO, encoding: "utf8" });
}
const SCAN_CACHE = new Map();

function scanJson(root) {
  if (!SCAN_CACHE.has(root)) {
    const r = runScanner(["--json", root]);
    assert.equal(r.status, 0, `graphscan --json ${root} failed: ${r.stderr}`);
    SCAN_CACHE.set(root, r.stdout);
  }
  return JSON.parse(SCAN_CACHE.get(root));
}

const fixture = (name) => join(FIXTURES, name);


test("comment-mention: a name in a comment is not a call — no edge", () => {
  const scan = scanJson(fixture("comment-mention"));
  assert.deepEqual(
    scan.edges,
    [],
    "a commented mention of b_thing produced an edge — comment stripping (hazard ①) is broken or missing",
  );
  assert.deepEqual(
    scan.modules.a.function_names,
    ["a_thing"],
    "module a's function list drifted from the fixture",
  );
});

test("source-idioms: $SCRIPT_DIR and line-continued repo-relative sources both resolve", () => {
  const scan = scanJson(fixture("source-idioms"));
  assert.deepEqual(
    scan.edges,
    [["a", "b"]],
    "the source idioms must resolve to exactly one deduped a→b edge — a scanner that handles only one idiom (or neither) mis-resolves the tree's real sourcing style",
  );
});

test("function-level-edge: a cross-module prefixed call resolves without a source line", () => {
  const scan = scanJson(fixture("function-level-edge"));
  assert.deepEqual(
    scan.edges,
    [["a", "b"]],
    "module a calls b_thing with no source line — function-level resolution through the defining module must produce a→b",
  );
  assert.deepEqual(scan.modules.a.depends_on, ["b"], "a must depend on b and nothing else");
  assert.equal(scan.modules.a.ce, 1, "a's efferent coupling is the a→b edge");
  assert.equal(scan.modules.b.ca, 1, "b's afferent coupling is the a→b edge");
  assert.equal(scan.modules.a.instability, 1, "a depends on b and nothing depends on a → I = 1");
});

test("name-collision: duplicate function names fail loudly naming both definitions", () => {
  const r = runScanner(["--json", fixture("name-collision")]);
  assert.notEqual(
    r.status,
    0,
    "two modules define dup_thing and the scanner exited 0 — it picked an owner silently instead of failing loud (never guess)",
  );
  assert.match(r.stderr, /dup_thing/, "the refusal must name the colliding function");
  assert.match(r.stderr, /a\.sh/, "the refusal must name the first definition's file");
  assert.match(r.stderr, /b\.sh/, "the refusal must name the second definition's file");
});

test("self-edge: a module calling its own function adds no module edge", () => {
  const scan = scanJson(fixture("self-edge"));
  assert.deepEqual(
    scan.edges,
    [],
    "a→a self-edges must be excluded — a function call inside the defining module is not a module dependency",
  );
  assert.equal(scan.modules.a.ce, 0, "a's efferent coupling stays 0");
  assert.deepEqual(
    scan.modules.a.function_names.sort(),
    ["a_helper", "a_thing"],
    "both of a's prefix-named functions must be discovered",
  );
});

test("the human table prints the note's §4 shape and summary line", () => {
  const r = runScanner([fixture("self-edge")]);
  assert.equal(r.status, 0, `default mode failed: ${r.stderr}`);
  for (const col of ["module", "LOC", "fns", "LOC/fn", "Ca", "Ce", "I", "depends-on"]) {
    assert.ok(r.stdout.includes(col), `the table header must carry the §4 column ${col}`);
  }
  assert.match(
    r.stdout,
    /nodes=2 · functions=3 · module-edges=0 · cycles: none/,
    "the summary line must read `nodes=N · functions=N · module-edges=N · cycles: …`",
  );
});


function gateA3Module(name, m, a3, violations) {
  if (a3 === undefined) return;
  if ("loc_per_fn" in a3) {
    if (m.depth.loc_per_fn === undefined) {
      violations.push(`A3 depth: ${name} shape changed (loc_per_fn budgeted, now loc ${m.depth.loc}) — re-derive deliberately (npm run complexity:rebaseline)`);
    } else if (m.depth.loc_per_fn > a3.loc_per_fn) {
      violations.push(`A3 depth: ${name} loc_per_fn ${m.depth.loc_per_fn} > budget ${a3.loc_per_fn} — split the phase or shrink the functions`);
    }
  } else {
    if (m.depth.loc === undefined) {
      violations.push(`A3 depth: ${name} shape changed (loc budgeted, now loc_per_fn ${m.depth.loc_per_fn}) — re-derive deliberately (npm run complexity:rebaseline)`);
    } else if (m.depth.loc > a3.loc) {
      violations.push(`A3 depth: ${name} loc ${m.depth.loc} > budget ${a3.loc} — split the module`);
    }
  }
}

function gateModules(scan, rules, violations) {
  for (const [name, m] of Object.entries(scan.modules)) gateA3Module(name, m, rules.A3_depth[name], violations);
}

function evaluateGate(scan, baseline) {
  const rules = baseline.rules;
  const violations = [];
  for (const cyc of scan.cycles) {
    violations.push(`A1 cycle: ${cyc.join(" → ")} — break the cycle (zero tolerance, cannot be baselined)`);
  }
  gateModules(scan, rules, violations);
  return { violations };
}

test("the committed baseline gates the current tree — all violations enumerated, then fail", () => {
  const scan = scanJson(REPO);
  const baseline = JSON.parse(readFileSync(BASELINE, "utf8"));
  const { violations } = evaluateGate(scan, baseline);
  assert.equal(
    violations.length,
    0,
    `the complexity gate found ${violations.length} violation(s):\n  ${violations.join("\n  ")}`,
  );
});

test("the echelon gate passes on today's tree; an infra error is reported as one, not as a finding", () => {
  const args = ["--gate", REPO, ...(process.env.VERIFY_BASE ? ["--base", process.env.VERIFY_BASE] : [])];
  const r = runScanner(args);
  if (r.status === 2) assert.fail(`INFRA ERROR (not an iteration): ${r.stdout}${r.stderr}`);
  for (const line of r.stdout.split("\n").filter((l) => l.startsWith("# "))) console.log(line);
  assert.equal(r.status, 0, `the echelon gate found:\n${r.stdout}${r.stderr}`);
});

test("the manifest has one entry per module and the upward-edge baseline is the six curated edges", () => {
  const scan = scanJson(REPO);
  const manifest = JSON.parse(readFileSync(resolve(REPO, ".complexity-echelons.json"), "utf8"));
  assert.deepEqual(Object.keys(manifest.echelons).sort(), Object.keys(scan.modules).sort(), "manifest keys must be exactly the module basenames");
  const baseline = JSON.parse(readFileSync(BASELINE, "utf8"));
  assert.ok(baseline.rules.A4_upward_edges.length <= 6, "the upward-edge baseline is shrink-only from the six curated edges");
});

test("A3: over-budget depth produces one line — rule, module, current vs budget", () => {
  const scan = scanJson(fixture("function-level-edge"));
  const tight = { rules: { A1_cycles: [], A3_depth: { a: { loc_per_fn: 1 }, b: { loc_per_fn: 1 } } } };
  const { violations } = evaluateGate(scan, tight);
  assert.ok(
    violations.some((v) => /^A3 depth: a loc_per_fn .* > budget 1 — /.test(v)),
    `A3's line must name rule, module, current depth and budget: ${violations.join("; ")}`,
  );
});

test("the baseline carries rules only — no timestamp, no churn, no line numbers", () => {
  const baseline = JSON.parse(readFileSync(BASELINE, "utf8"));
  assert.deepEqual(
    Object.keys(baseline),
    ["rules"],
    "the baseline must be exactly { rules: … } — no timestamp, no metadata",
  );
  assert.deepEqual(
    Object.keys(baseline.rules).sort(),
    ["A1_cycles", "A3_depth", "A4_upward_edges"],
    "the baseline must carry exactly the three ratchet rules",
  );
  assert.ok(
    !JSON.stringify(baseline).includes("churn"),
    "churn is history-shaped (note §2.4) — never in the baseline, never gated",
  );
});

test("--churn appends the interpretive tier to the scan and never to the baseline", () => {
  const r = runScanner(["--json", "--churn", REPO]);
  assert.equal(r.status, 0, `--churn scan failed: ${r.stderr}`);
  const scan = JSON.parse(r.stdout);
  assert.ok(scan.churn && typeof scan.churn === "object", "--churn must append a churn map");
  assert.ok(Array.isArray(scan.logical_coupling), "--churn must append logical_coupling pairs");
  const baseline = JSON.parse(readFileSync(BASELINE, "utf8"));
  assert.ok(
    !("churn" in baseline.rules && "logical_coupling" in baseline.rules),
    "the interpretive tier must never be baselined (note §2.4: history-shaped, unratchetable)",
  );
});

test("npm run complexity:rebaseline round-trips byte-stably on an unchanged tree (#136 AC4)", () => {
  const before = readFileSync(BASELINE);
  const r = runScanner(["--rebaseline"]);
  assert.equal(r.status, 0, `rebaseline failed: ${r.stderr}`);
  try {
    const after = readFileSync(BASELINE);
    assert.ok(
      before.equals(after),
      "regenerating the baseline changed bytes on an unchanged tree — the scanner is nondeterministic or the tree moved; inspect the diff before re-blessing",
    );
  } finally {
    writeFileSync(BASELINE, before);
  }
});
