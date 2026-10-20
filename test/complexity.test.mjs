// Seam: the scanner CLI, `python3 bin/lib/graphscan.py [ROOT]` (#136) — the
// shell module graph the review loop measures. Two layers live in this file:
//
// 1. THE GROUND-TRUTH CORPUS (test/fixtures/graphscan/<case>/): tiny
//    two-module trees that ARE the §3.2 hazards. Each case must fail against
//    a naive scanner (function-name grep, no comment stripping, no source
//    handling, collisions silently resolved to first owner, self-edges
//    emitted) — that is what makes them ground truth rather than tautology:
//    - comment-mention:  a name in a COMMENT is not a call → no edge
//    - source-idioms:    both `source "$SCRIPT_DIR/lib/b.sh"` and the
//                        line-continued `source bin/lib/b.sh \` resolve
//    - function-level-edge: a cross-module prefixed call with no `source`
//                          still resolves through the defining module
//    - name-collision:   two modules defining the same function name → the
//                        scanner exits non-zero naming both definitions
//                        (loud failure, never guess)
//    - self-edge:        a module calling its own function → no edge
//
// 2. THE GATE (A1–A4) over the committed .complexity-baseline.json: any
//    cycle fails (zero tolerance, unbaselined); a module's Ce above its
//    A2_fanout budget fails; depth above its A3_depth budget fails; an edge
//    absent from A4_edges fails. A module absent from the baseline passes
//    with an `unbudgeted` line (edges still gate via A4); a baseline entry
//    no longer violated passes with a `baseline can shrink` notice. ALL
//    violations are enumerated, then the gate fails. Violation identity is
//    (rule, module) or (rule, from, to) — never line numbers, no timestamp.
//    Churn is history-shaped (note §2.4): never in the baseline, never gated.
//
// Misses: runtime behavior of the measured modules (needs docker) — this
// file measures shape, not behavior. No network: the scanner is stdlib-only
// and the churn tier reads local git history only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const REPO = resolve(import.meta.dirname, "..");
const SCANNER = resolve(REPO, "bin", "lib", "graphscan.py");
const BASELINE = resolve(REPO, ".complexity-baseline.json");
const FIXTURES = resolve(import.meta.dirname, "fixtures", "graphscan");

function runScanner(args) {
  return spawnSync("python3", [SCANNER, ...args], { cwd: REPO, encoding: "utf8" });
}

function scanJson(root) {
  const r = runScanner(["--json", root]);
  assert.equal(r.status, 0, `graphscan --json ${root} failed: ${r.stderr}`);
  return JSON.parse(r.stdout);
}

const fixture = (name) => join(FIXTURES, name);

// ---------------------------------------------------------------------------
// 1. Ground-truth corpus — the §3.2 hazards
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// 2. The gate (A1–A4) — evaluate() is the test-side ratchet; the scanner
//    only measures. Synthetic cases below prove each rule's failure output.
// ---------------------------------------------------------------------------

function evaluateGate(scan, baseline) {
  const rules = baseline.rules;
  const violations = [];
  const notices = [];
  for (const cyc of scan.cycles) {
    violations.push(`A1 cycle: ${cyc.join(" → ")} — break the cycle (zero tolerance, cannot be baselined)`);
  }
  for (const [name, m] of Object.entries(scan.modules)) {
    const a2 = rules.A2_fanout[name];
    if (a2 === undefined) {
      notices.push(
        `unbudgeted: ${name} (Ce ${m.ce}) — edges still gate via A4; budget it in the next deliberate re-derivation (npm run complexity:rebaseline)`,
      );
    } else if (m.ce > a2) {
      violations.push(`A2 fan-out: ${name} Ce ${m.ce} > budget ${a2} — point dependencies toward stability or consolidate`);
    }
    const a3 = rules.A3_depth[name];
    if (a3 === undefined) continue; // unbudgeted line already emitted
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
  for (const name of Object.keys(rules.A2_fanout)) {
    if (!scan.modules[name]) {
      notices.push(`baseline can shrink: ${name} left the tree (npm run complexity:rebaseline)`);
    }
  }
  const declared = new Set(rules.A4_edges.map((e) => e.join("\u0000")));
  for (const [from, to] of scan.edges) {
    if (!declared.has(`${from}\u0000${to}`)) {
      violations.push(`A4 edge: ${from} → ${to} is not declared in the baseline — remove the dependency or re-derive deliberately (npm run complexity:rebaseline)`);
    }
  }
  for (const [from, to] of rules.A4_edges) {
    if (!scan.edges.some((e) => e[0] === from && e[1] === to)) {
      notices.push(`baseline can shrink: edge ${from} → ${to} no longer exists (npm run complexity:rebaseline)`);
    }
  }
  return { violations, notices };
}

test("the committed baseline gates the current tree — all violations enumerated, then fail", () => {
  const scan = scanJson(REPO);
  const baseline = JSON.parse(readFileSync(BASELINE, "utf8"));
  const { violations, notices } = evaluateGate(scan, baseline);
  for (const n of notices) console.log(`# ${n}`);
  assert.equal(
    violations.length,
    0,
    `the complexity gate found ${violations.length} violation(s):\n  ${violations.join("\n  ")}`,
  );
});

test("A4: a synthetic new cross-module edge fails the gate; deleting one passes with a shrink notice (#136 AC3)", () => {
  const scan = scanJson(fixture("function-level-edge")); // real scan with edge a→b
  const noA4 = { rules: { A1_cycles: [], A2_fanout: { a: 1, b: 0 }, A3_depth: {}, A4_edges: [] } };
  const withA4 = { rules: { ...noA4.rules, A4_edges: [["a", "b"]] } };
  assert.ok(
    evaluateGate(scan, noA4).violations.some((v) => v.includes("A4 edge: a → b")),
    "an undeclared edge must produce an A4 violation naming the pair",
  );
  const gated = evaluateGate(scan, withA4);
  assert.equal(gated.violations.length, 0, `a declared edge must not violate: ${gated.violations.join("; ")}`);
  const shrunk = structuredClone(scan);
  shrunk.edges = [];
  shrunk.modules.a.ce = 0;
  shrunk.modules.a.depends_on = [];
  shrunk.modules.b.ca = 0;
  const afterDelete = evaluateGate(shrunk, withA4);
  assert.equal(afterDelete.violations.length, 0, "deleting a declared edge must not violate");
  assert.ok(
    afterDelete.notices.some((n) => n.includes("baseline can shrink: edge a → b")),
    "a baseline edge that no longer exists must print the shrink notice",
  );
});

test("A2/A3: over-budget Ce and depth produce one line each — rule, module, current vs budget", () => {
  const scan = scanJson(fixture("function-level-edge"));
  const tight = {
    rules: {
      A1_cycles: [],
      A2_fanout: { a: 0, b: 0 },
      A3_depth: { a: { loc_per_fn: 1 }, b: { loc_per_fn: 1 } },
      A4_edges: [["a", "b"]],
    },
  };
  const { violations } = evaluateGate(scan, tight);
  assert.ok(
    violations.some((v) => /^A2 fan-out: a Ce 1 > budget 0 — /.test(v)),
    `A2's line must name rule, module, current Ce and budget: ${violations.join("; ")}`,
  );
  assert.ok(
    violations.some((v) => /^A3 depth: a loc_per_fn .* > budget 1 — /.test(v)),
    `A3's line must name rule, module, current depth and budget: ${violations.join("; ")}`,
  );
  // a breaches both its budgets (Ce 1 > 0, loc_per_fn 2 > 1); b's budgets are
  // exactly met — not violations. Enumeration, not first-hit: both lines out.
  assert.equal(violations.length, 2, "every violation must be enumerated, not just the first");
});

test("unbudgeted modules pass with one informational line, edges still gated", () => {
  const scan = scanJson(fixture("function-level-edge"));
  const empty = { rules: { A1_cycles: [], A2_fanout: {}, A3_depth: {}, A4_edges: [["a", "b"]] } };
  const { violations, notices } = evaluateGate(scan, empty);
  assert.equal(violations.length, 0, "an unbudgeted module must not fail A2/A3");
  assert.deepEqual(
    notices.filter((n) => n.startsWith("unbudgeted")).map((n) => n.replace(/ \(.*\)/, "")).sort(),
    ["unbudgeted: a", "unbudgeted: b"],
    "each unbudgeted module gets exactly one informational line",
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
    ["A1_cycles", "A2_fanout", "A3_depth", "A4_edges"],
    "the baseline must carry exactly the four ratchet rules",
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
  const after = readFileSync(BASELINE);
  try {
    assert.ok(
      before.equals(after),
      "regenerating the baseline changed bytes on an unchanged tree — the scanner is nondeterministic or the tree moved; inspect the diff before re-blessing",
    );
  } finally {
    writeFileSync(BASELINE, before); // keep the tree byte-clean even on failure
  }
});
