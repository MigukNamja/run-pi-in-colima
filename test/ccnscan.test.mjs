/**
 * Seam: bin/lib/ccnscan.py — the per-function complexity census (#622).
 *
 * The census answers a question no other gate in this repo asks: how many
 * decisions does ONE function make. docs/architecture/gates.md's `complexity`
 * row measures the module graph — cycles, fan-out, depth — and never looks
 * inside a body, so a 49-branch function and a 3-branch one are the same
 * module to every gate that ships.
 *
 * The fixtures pin the definition, not an implementation: one decision point
 * per `if` / `for` / `while` / `catch` / `case` / `&&` / `||` / `??` / ternary,
 * plus `-a`/`-o` inside bash `[[ ]]`; length is the extent from the signature
 * to the closing brace; and anything the tokenizer cannot decide (comments,
 * strings, templates, regex literals, substitutions, heredoc bodies) is opaque
 * rather than guessed. A scanner that reads a `}` inside a string as the end
 * of a body reports a 3-line logging function at CCN 66 — the older throwaway
 * probe in #622's history did exactly that, which is why the fixtures below
 * lean so hard on quoting.
 *
 * The last tests are the wiring: the census refuses at the mirror's `ccn`
 * step, the push gate's `GATE_STEPS`, `test.yml` and `npm run gate`, and the
 * gates inventory carries the row — so a repo that ships the scanner without a
 * caller fails here, not in a decade of green pushes. The file-length pass
 * (#657, ADR-0059) shares the scanner and this suite: absolute at 150 for a
 * file with no baseline entry, recorded for a baselined one, JSON data at 400,
 * and a shrink-only baseline whose rebaseline refuses to raise the total.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";

const REPO = resolve(import.meta.dirname, "..");
const SCANNER = resolve(REPO, "bin", "lib", "ccnscan.py");
const FIXTURES = resolve(import.meta.dirname, "fixtures", "ccnscan");

const fixture = (name) => join(FIXTURES, name);

function run(args) {
  return spawnSync("python3", [SCANNER, ...args], { cwd: REPO, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

function scanJson(root, extra = []) {
  const r = run(["--json", "--all", ...extra, root]);
  assert.equal(r.status, 0, `ccnscan --json ${root} failed: ${r.stderr}`);
  return JSON.parse(r.stdout);
}

function extents(root) {
  const seen = new Map();
  for (const f of scanJson(root).functions) {
    seen.set(f.name, { ccn: f.ccn, lines: f.lines, line: f.line, path: f.path });
  }
  return seen;
}

const PINNED = [
  ["regex-vs-division", "twoMatches", { ccn: 2, lines: 4, why: "a regex literal's braces and slashes are opaque; the ternary counts once, the division never" }],
  ["template-interpolation", "greet", { ccn: 2, lines: 5, why: "a template's `${...}` and its `${a ?? b}` decision are counted; the object literal's braces are opaque" }],
  ["arrow-object-body", "shape", { ccn: 2, lines: 1, why: "a parenthesized object literal is an expression body, not a block that swallows the rest of the file" }],
  ["else-if-chain", "grade", { ccn: 4, lines: 10, why: "each `else if` is one decision; the trailing `return` adds none" }],
  ["switch-fallthrough", "label", { ccn: 4, lines: 11, why: "each `case` counts once even when it falls through; `default` is the residual, not a branch" }],
  ["ternary-default-param", "pick", { ccn: 3, lines: 3, why: "a default parameter's ternary is inside the signature and still counts" }],
  ["comment-braces", "only", { ccn: 1, lines: 5, why: "`if (a) { }` in a line and block comment is text — counting it would inflate a pure pass-through" }],
  ["string-brace", "braced", { ccn: 1, lines: 5, why: "a `}` inside a quoted string cannot close the body, and quoted operators are text" }],
  ["indented-close", "close_one", { ccn: 2, lines: 6, why: "bash allows the closing brace at any column; indentation is not the delimiter" }],
  ["command-substitution", "with_subst", { ccn: 2, lines: 7, why: "decisions inside `$( ... )` are opaque by choice, and the quoted `}` there cannot close the function" }],
  ["param-expansion", "with_params", { ccn: 2, lines: 7, why: "`${1:-{none}}` nests a brace inside an expansion — the extent is unmoved" }],
  ["arithmetic-expansion", "with_arith", { ccn: 2, lines: 7, why: "`$(( ... ))` is arithmetic, not a body: its parens and the `while` count once each" }],
  ["heredoc-braces", "with_heredoc", { ccn: 2, lines: 9, why: "a heredoc body is data — the `if (x) { && ||` line inside it is not a decision of this function" }],
  ["case-patterns", "with_case", { ccn: 4, lines: 13, why: "`a|b)`, `(c)` and `*)` are three branches plus the function's own base" }],
  ["dbl-bracket", "with_db", { ccn: 5, lines: 6, why: "`&&` inside `[[ ]]` and the short-circuit `&&` after it each count, and so does `-a` inside the test" }],
  ["backslash-continued", "with_continuation", { ccn: 3, lines: 6, why: "a line-continued `&&` is the same decision as an unbroken one" }],
  ["hash-after-quote", "with_hash", { ccn: 2, lines: 7, why: "`#` inside a quoted word is text; only an unquoted `#` opening a word starts a comment" }],
  ["python-keywords", "classify", { ccn: 8, lines: 10, why: "`and`/`or`/inline `if` count, `else`/`try`/`finally` are not decisions, and `except` is" }],
];

test("the fixture corpus pins one extent per construct — CCN and length both (never guess, never inflate)", () => {
  for (const [dir, name, want] of PINNED) {
    const seen = extents(fixture(dir));
    const got = seen.get(name);
    assert.ok(got, `${dir}: the scanner found no function named ${name} — it found: ${[...seen.keys()].join(", ") || "nothing"}`);
    assert.equal(got.ccn, want.ccn, `${dir}/${name}: CCN ${got.ccn}, expected ${want.ccn} — ${want.why}`);
    assert.equal(got.lines, want.lines, `${dir}/${name}: ${got.lines} lines, expected ${want.lines} — ${want.why}`);
  }
});

test("a body the scanner cannot close is refused with path:line and exit 2 — never a guess at where it ended", () => {
  const r = run([fixture("unparseable")]);
  assert.equal(r.status, 2, `an unbalanced body must exit 2, got ${r.status}: ${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /broken\.mjs:1/, "the refusal must name the file and line that opened the body");
  assert.doesNotMatch(r.stdout, /broken/, "a refused scan prints no census — a partial census is a wrong census");
});

const SKIPPED = [
  "node_modules",
  ".sandcastle",
  "vito/front-end",
  "test/fixtures",
  "tmp",
  "coverage",
  "dist",
  ".venv",
  "__pycache__",
  ".repowise",
  ".scratch",
];

function exclusionTree() {
  const root = mkdtempSync(join(tmpdir(), "ccnscan-excluded-"));
  const one = (dir, name) =>
    writeFileSync(join(root, dir, name), `function from_${name.replace(/\W/g, "_")}(a) {\n  return a;\n}\n`);
  mkdirSync(root, { recursive: true });
  one(".", "keep.mjs");
  writeFileSync(join(root, "keep.sh"), "kept_sh() {\n  echo a\n}\n");
  writeFileSync(join(root, "keep.py"), "def kept_py(a):\n    return a\n");
  try {
    for (const dir of SKIPPED) {
      mkdirSync(join(root, dir), { recursive: true });
      one(dir, "dep.mjs");
    }
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
  return root;
}

test("the census skips vendored, generated and twin trees — a rendered copy is not a second function", () => {
  const root = exclusionTree();
  try {
    const paths = scanJson(root).functions.map((f) => f.path).sort();
    assert.deepEqual(
      paths,
      ["keep.mjs", "keep.py", "keep.sh"],
      `a source under any of ${SKIPPED.join(", ")} leaked into the census: .sandcastle holds byte-identical rendered twins of the service sources, so counting both double-counts every hotspot`,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the gate vocabulary: --ccn/--lines move the ceiling, and --fail refuses only when asked (#626 wires it)", () => {
  const report = run([fixture("else-if-chain")]);
  assert.equal(report.status, 0, "report-only is the default — the census is evidence until #626 wires it into the gate");
  assert.match(report.stdout, /\(nothing over the ceiling\)/, "grade is CCN 4 and under a ceiling of 10");

  const narrowed = run(["--ccn", "3", fixture("else-if-chain")]);
  assert.match(narrowed.stdout, /grade ccn=4 lines=10/, "--ccn 3 must surface grade, and the row states both numbers");

  const refused = run(["--fail", "--ccn", "3", fixture("else-if-chain")]);
  assert.equal(refused.status, 1, "--fail must exit 1 when a function is over the ceiling");

  const raised = run(["--fail", "--ccn", "4", "--lines", "10", fixture("else-if-chain")]);
  assert.equal(raised.status, 0, "the ceilings are inclusive: a function AT the ceiling is not over it");

  const quiet = run(["--ccn", "10", fixture("else-if-chain")]);
  assert.match(quiet.stdout, /\(nothing over the ceiling\)/, "under the ceiling the table says so rather than printing rows");
});

test("the human table names every over-ceiling function worst-first and closes with its counts", () => {
  const r = run([fixture("string-brace")]);
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.trimEnd().split("\n");
  assert.match(lines[0], /^ccnscan — CCN > 10 or > 50 lines/, "the header states the ceilings it applied");
  assert.match(lines.at(-1), /^files=1 functions=1 ccn-over=0 length-over=0$/, "the summary line carries files, functions and both over-ceiling counts");

  const ordered = run(["--all", fixture("else-if-chain")]).stdout.trimEnd().split("\n").slice(1, -1).map((l) => l.split(" ")[1]);
  assert.deepEqual(ordered, ["grade"], "a one-function fixture still prints exactly one row");
});

test("the shipped tree parses: every tracked first-party source is scanned and #622's named hotspots stay under the ceiling", () => {
  const scan = scanJson(REPO);
  assert.ok(scan.counts.files > 200, `expected the real tree to carry hundreds of sources, scanned ${scan.counts.files}`);
  assert.ok(scan.counts.functions > 3000, `expected thousands of functions, counted ${scan.counts.functions}`);

  const over = new Map(
    scan.functions.filter((f) => f.ccn > 10 || f.lines > 50).map((f) => [`${f.path}:${f.name}`, f]),
  );
  for (const fixed of [
    ".github/scripts/domains.mjs:select",
    ".github/scripts/egress-deny.mjs:denyPlan",
    "afk-run/test/afkqueue.test.mjs:fakeGh",
    "afk-run/test/afkqueue.test.mjs:gh",
    "afk-run/test/afkqueue.test.mjs:runQ",
  ]) {
    assert.ok(!over.has(fixed), `${fixed} was #622's named hotspot and #625/#635 brought it under the ceiling — if it is over again, the carve regressed`);
  }
  assert.ok(
    !scan.functions.some((f) => f.path.startsWith(".sandcastle/")),
    "the rendered twins under .sandcastle/ must never enter the census",
  );
});

test("#653: the wiring — the mirror's step, the hook's step list, test.yml, npm run gate and the gates row all carry the census", () => {
  const verify = readFileSync(resolve(REPO, ".github", "scripts", "verify-local.sh"), "utf8");
  assert.match(
    verify,
    /STEPS=\(deps comments secrets assertions workflows health ccn filelength reachability complexity suite\)/,
    "the census sits with the other whole-tree shape steps, after the ratchet",
  );
  assert.match(verify, /ccn\) step_ccn ;;/, "the dispatch arm exists");
  assert.match(
    verify,
    /python3 bin\/lib\/ccnscan\.py \. --fail/,
    "the step scans the whole tree and refuses with --fail — no diff scope, and no npm wrapper to swallow the flag",
  );
  assert.match(verify, /ccn\) printf '%s\\n' "install python3 \(the census is python3 and its standard library only\)"/, "the hint names the missing interpreter");
  const hook = readFileSync(resolve(REPO, ".githooks", "pre-push"), "utf8");
  assert.match(hook, /GATE_STEPS=\(comments secrets assertions ccn filelength complexity suite\)/, "the push gate runs the census for every committer");
  const workflow = readFileSync(resolve(REPO, ".github", "workflows", "test.yml"), "utf8");
  assert.match(workflow, /verify-local\.sh --only ccn --strict/, "test.yml runs the step fail-fast and strictly");
  const pkg = JSON.parse(readFileSync(resolve(REPO, "package.json"), "utf8"));
  assert.match(pkg.scripts.gate, /--only ccn/, "npm run gate is the push gate's command");
  const gates = readFileSync(resolve(REPO, "docs", "architecture", "gates.md"), "utf8");
  assert.match(gates, /^\| `ccn` \|/m, "the gates inventory carries the row that names this suite");
});

const RATCHET = ".functionlength-baseline.json";
const fnLines = (n) =>
  `export function long() {\n${Array.from({ length: n - 2 }, (_, i) => `  void ${i};`).join("\n")}\n}\n`;
const fnTree = (files, total) => {
  const root = mkdtempSync(join(tmpdir(), "ccnscan-functionlength-"));
  writeTree(root, files);
  if (total !== null) writeFileSync(join(root, RATCHET), JSON.stringify({ total }) + "\n");
  return root;
};
const runFn = (args) => spawnSync("python3", [SCANNER, ...args], { cwd: REPO, encoding: "utf8" });

test("#658: the function ceiling is 50 lines and the edge is inclusive — a function AT 50 is not over it, 51 is", () => {
  const root = fnTree({ "edge.mjs": fnLines(50) }, 0);
  try {
    const at = runFn([root, "--fail"]);
    assert.equal(at.status, 0, `stdout: ${at.stdout}\nstderr: ${at.stderr}`);
    assert.match(at.stdout, /CCN > 10 or > 50 lines/, "the header states the ceiling the gate applied");
    assert.match(censusLine(at.stdout), /^files=1 functions=1 ccn-over=0 length-over=0 recorded=0$/, "at the edge is not over it");
    writeFileSync(join(root, "edge.mjs"), fnLines(51));
    const over = runFn([root, "--fail"]);
    assert.equal(over.status, 1, `one line past the edge must refuse: ${over.stdout}`);
    assert.match(over.stdout, /edge\.mjs:1 long ccn=1 lines=51/, "the refusal names the offender and its length");
    assert.match(censusLine(over.stdout), /ccn-over=0 length-over=1 recorded=0$/, "the census names which ceiling the offender broke, and the count it is held against");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("#658: a missing ratchet is no refusal on a clean tree and an exit 2 on an over-ceiling one — never a silent pass", () => {
  const dirty = fnTree({ "big.mjs": fnLines(80) }, null);
  const clean = fnTree({ "ok.mjs": fnLines(10) }, null);
  try {
    const refused = runFn([dirty, "--fail"]);
    assert.equal(refused.status, 2, `stdout: ${refused.stdout}\nstderr: ${refused.stderr}`);
    assert.match(refused.stderr, /the baseline is missing — 1 functions are over the ceiling/);
    assert.equal(runFn([clean, "--fail"]).status, 0, "a tree with no debt needs no recorded total — a provisioned repo or a fixture passes without one");
  } finally {
    rmSync(dirty, { recursive: true, force: true });
    rmSync(clean, { recursive: true, force: true });
  }
});

test("#658: the over-count ratchet holds at the record, refuses a rise, and a rebaseline can only lower it", () => {
  const root = fnTree({ "a.mjs": fnLines(60), "b.mjs": fnLines(70) }, 2);
  try {
    assert.equal(runFn([root, "--fail"]).status, 0, "at the recorded count the gate passes");
    assert.equal(JSON.parse(runFn([root, "--json", "--all"]).stdout).counts.recorded, 2, "the census reports the record it judged against");
    writeFileSync(join(root, "c.mjs"), fnLines(55));
    const risen = runFn([root, "--fail"]);
    assert.equal(risen.status, 1, "a new over-ceiling function must refuse even though the ceiling is recorded");
    assert.match(censusLine(risen.stdout), /ccn-over=0 length-over=3 recorded=2$/);
    const raise = runFn([root, "--rebaseline-functions"]);
    assert.equal(raise.status, 2, "the ratchet is shrink-only: a rebaseline cannot legalize a rise");
    assert.match(raise.stderr, /the total would rise from 2 to 3/);
    assert.deepEqual(JSON.parse(readFileSync(join(root, RATCHET), "utf8")), { total: 2 }, "the refused rebaseline wrote nothing");
    const unargued = runFn([root, "--rebaseline-functions", "--reset"]);
    assert.equal(unargued.status, 2);
    assert.match(unargued.stderr, /--reset needs --grew-because/);
    const raised = runFn([root, "--rebaseline-functions", "--reset", "--grew-because", "a planted third offender"]);
    assert.equal(raised.status, 0, `stderr: ${raised.stderr}`);
    assert.match(raised.stdout, /reset: the total rises from 2 to 3 — reason: a planted third offender/);
    assert.deepEqual(JSON.parse(readFileSync(join(root, RATCHET), "utf8")), { total: 3 });
    rmSync(join(root, "c.mjs"));
    const lowered = runFn([root, "--rebaseline-functions"]);
    assert.equal(lowered.status, 0, `stderr: ${lowered.stderr}`);
    assert.deepEqual(JSON.parse(readFileSync(join(root, RATCHET), "utf8")), { total: 2 }, "a cleave landing lowers the count without ceremony — that is the wave paying the debt");
    const both = runFn([root, "--rebaseline", "--rebaseline-functions"]);
    assert.equal(both.status, 2, "the file baseline and the function ratchet are written one at a time");
    assert.match(both.stderr, /pass one/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  const virgin = fnTree({ "a.mjs": fnLines(60) }, null);
  try {
    const fromNothing = runFn([virgin, "--rebaseline-functions"]);
    assert.equal(fromNothing.status, 2, "a missing ratchet is not a raise from nothing (ADR-0061)");
    assert.match(fromNothing.stderr, /is missing, so there is no prior total/);
    const seeded = runFn([virgin, "--rebaseline-functions", "--reset", "--grew-because", "the fixture has no baseline yet"]);
    assert.equal(seeded.status, 0, `stderr: ${seeded.stderr}`);
    assert.deepEqual(JSON.parse(readFileSync(join(virgin, RATCHET), "utf8")), { total: 1 });
  } finally {
    rmSync(virgin, { recursive: true, force: true });
  }
});

test("#658: the shipped tree passes the flip through the ratchet, and the census agrees with the baseline on disk", () => {
  const r = run([".", "--fail"]);
  assert.equal(r.status, 0, `stdout: ${r.stdout}\nstderr: ${r.stderr}`);
  const m = censusLine(r.stdout).match(/^files=(\d+) functions=(\d+) ccn-over=(\d+) length-over=(\d+) recorded=(\d+)$/);
  assert.ok(m, `the census line: ${censusLine(r.stdout)}`);
  assert.equal(Number(m[3]), 0, "this tree carries no complexity offender — CCN 10 is absolute, so one would refuse regardless of the record");
  assert.ok(Number(m[4]) <= Number(m[5]), "the length over-count never rises past the record");
  assert.equal(JSON.parse(readFileSync(join(REPO, RATCHET), "utf8")).total, Number(m[5]), "the recorded total is the baseline on disk");
  const json = scanJson(REPO).counts;
  assert.equal(json.length_over, Number(m[4]), "the json census and the table count the same functions");
  assert.equal(json.ccn_over, Number(m[3]));
});

test("#658: CCN 10 is absolute — an over-complex function refuses, and no rebaseline can record it away", () => {
  const root = fnTree({ "deep.mjs": `export function deep(n) {\n${Array.from({ length: 12 }, (_, i) => `  if (n === ${i}) return ${i};`).join("\n")}\n  return -1;\n}\n` }, 0);
  try {
    const refused = runFn([root, "--fail"]);
    assert.equal(refused.status, 1, `stdout: ${refused.stdout}\nstderr: ${refused.stderr}`);
    assert.match(censusLine(refused.stdout), /ccn-over=1 length-over=0 recorded=0/, "the census names the complexity offender — a shape the record never holds");
    const reset = runFn([root, "--rebaseline-functions", "--reset", "--grew-because", "planting a complexity offender"]);
    assert.equal(reset.status, 0, `stderr: ${reset.stderr}`);
    assert.deepEqual(JSON.parse(readFileSync(join(root, RATCHET), "utf8")), { total: 0 }, "the ratchet records length debt only, so the offender cannot be written into it");
    assert.equal(runFn([root, "--fail"]).status, 1, "and it still refuses after the rebaseline — CCN 10 has no record to hide behind");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("#658: an offender that disappears never blocks — the gate passes on the shrink and a rebaseline records the fall", () => {
  const root = fnTree({ "gone.mjs": fnLines(90) }, 1);
  try {
    assert.equal(runFn([root, "--fail"]).status, 0);
    rmSync(join(root, "gone.mjs"));
    const shrunk = runFn([root, "--fail"]);
    assert.equal(shrunk.status, 0, "a paid-down function leaves the record ahead of the tree, which is the direction the ratchet wants");
    assert.match(censusLine(shrunk.stdout), /^files=0 functions=0 ccn-over=0 length-over=0 recorded=1$/, "the stale record is reported, never hidden");
    assert.equal(runFn([root, "--rebaseline-functions"]).status, 0);
    assert.deepEqual(JSON.parse(readFileSync(join(root, RATCHET), "utf8")), { total: 0 }, "the count follows the tree down to zero");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("#658: a source under a directory named test is judged — decision 4's struck exemption is pinned here", () => {
  const root = fnTree({ "test/double.mjs": fnLines(122) }, 0);
  try {
    const table = runFn([root]);
    assert.match(table.stdout, /files=1 functions=1 ccn-over=0 length-over=1/, "a test double is in the census, not exempt from it");
    const refused = runFn([root, "--fail"]);
    assert.equal(refused.status, 1, `stdout: ${refused.stdout}\nstderr: ${refused.stderr}`);
    assert.match(refused.stdout, /test\/double\.mjs:1 long ccn=1 lines=122/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const codeLines = (n) => `${Array.from({ length: n }, (_, i) => `export const v${i} = ${i};`).join("\n")}\n`;
const jsonLines = (n) => `{\n${Array.from({ length: n - 3 }, (_, i) => `  "k${i}": ${i},`).join("\n")}\n  "last": 1\n}\n`;
const writeTree = (root, files) => {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(root, name, ".."), { recursive: true });
    writeFileSync(join(root, name), text);
  }
};
const runFiles = (args) => spawnSync("python3", [SCANNER, ...args], { cwd: REPO, encoding: "utf8" });
const censusLine = (out) => out.trim().split("\n").at(-1);
const tempTree = (files, baseline = { total: 0 }) => {
  const root = mkdtempSync(join(tmpdir(), "ccnscan-filelength-"));
  writeTree(root, files);
  writeFileSync(join(root, ".filelength-baseline.json"), JSON.stringify(baseline) + "\n");
  return root;
};

test("#657: a file over its kind's ceiling with no baseline entry is refused absolutely — the new-file ceiling bites from day one", () => {
  const root = tempTree({ "big.mjs": codeLines(200), "at.mjs": codeLines(150) });
  try {
    const r = runFiles([root, "--files", "--fail"]);
    assert.equal(r.status, 1, `stdout: ${r.stdout}\nstderr: ${r.stderr}`);
    assert.match(r.stdout, /big\.mjs lines=200 ceiling=150/, "the offender is named in the pinned shape");
    assert.ok(!r.stdout.includes("at.mjs"), "a file exactly at the ceiling is within it");
    assert.equal(censusLine(r.stdout), "files=3 over=1 baselined=0", "the census line prints on every run — the baseline itself is a judged JSON file");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("#657: the ceilings are per kind — code at 150, JSON data at 400, and the generated JSONs are excluded by name", () => {
  const root = tempTree({
    "data.json": jsonLines(401),
    "data-ok.json": jsonLines(400),
    "package-lock.json": jsonLines(500),
    ".complexity-baseline.json": jsonLines(500),
  });
  try {
    const r = runFiles([root, "--files", "--fail"]);
    assert.equal(r.status, 1, `stdout: ${r.stdout}\nstderr: ${r.stderr}`);
    assert.match(r.stdout, /data\.json lines=401 ceiling=400/);
    assert.ok(!r.stdout.includes("data-ok.json"), "400 lines is within the data ceiling");
    assert.ok(!r.stdout.includes("package-lock.json"), "the generated lockfile is never judged — nobody edits it by hand");
    assert.ok(!r.stdout.includes(".complexity-baseline.json"), "the complexity baseline is never judged by this pass");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("#657: the judged set carries the extensionless scripts under .githooks/ and the awk and template files a suffix walk would miss", () => {
  const root = tempTree({
    ".githooks/pre-push": codeLines(200),
    "sieve.awk": codeLines(160),
    "Dockerfile.tpl": codeLines(155),
    "README": codeLines(300),
  });
  try {
    const r = runFiles([root, "--files", "--fail"]);
    assert.equal(r.status, 1, `stdout: ${r.stdout}\nstderr: ${r.stderr}`);
    assert.match(r.stdout, /\.githooks\/pre-push lines=200 ceiling=150/);
    assert.match(r.stdout, /sieve\.awk lines=160 ceiling=150/);
    assert.match(r.stdout, /Dockerfile\.tpl lines=155 ceiling=150/);
    assert.ok(!r.stdout.includes("README "), "an extensionless file outside .githooks/ is outside the judged set");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("#657: the shrink-only ratchet — a baselined file is refused only for growing past its recorded length, never for shrinking", () => {
  const root = tempTree({ "big.mjs": codeLines(180) }, { total: 180, "big.mjs": 180 });
  try {
    assert.equal(runFiles([root, "--files", "--fail"]).status, 0, "at the recorded length the file passes, though it is over the absolute ceiling");
    writeFileSync(join(root, "big.mjs"), codeLines(181));
    const grown = runFiles([root, "--files", "--fail"]);
    assert.equal(grown.status, 1, `stdout: ${grown.stdout}`);
    assert.match(grown.stdout, /big\.mjs lines=181 recorded=180/, "a baselined growth is named with the recorded bound, not the ceiling");
    writeFileSync(join(root, "big.mjs"), codeLines(160));
    const shrunk = runFiles([root, "--files", "--fail"]);
    assert.equal(shrunk.status, 0, "shrinking is free — the recorded bound governs a baselined file, so a carve cannot be undone by the gate");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("#657: a missing, unparsable or stale baseline is an exit 2 — the pass cannot do its job, and a stale entry is never ignored", () => {
  const root = mkdtempSync(join(tmpdir(), "ccnscan-filelength-"));
  try {
    writeFileSync(join(root, "app.mjs"), codeLines(10));
    const missing = runFiles([root, "--files"]);
    assert.equal(missing.status, 2);
    assert.match(missing.stderr, /the baseline is missing/);
    writeFileSync(join(root, ".filelength-baseline.json"), "{not json\n");
    const unparsable = runFiles([root, "--files"]);
    assert.equal(unparsable.status, 2);
    assert.match(unparsable.stderr, /the baseline is unparsable/);
    writeFileSync(join(root, ".filelength-baseline.json"), JSON.stringify({ total: 5, "ghost.mjs": 5 }) + "\n");
    const stale = runFiles([root, "--files"]);
    assert.equal(stale.status, 2, `stdout: ${stale.stdout}\nstderr: ${stale.stderr}`);
    assert.match(stale.stderr, /a stale entry for ghost\.mjs/, "an entry for a path no longer in the judged set is refused, never silently ignored");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("#657: --rebaseline writes the over-ceiling set, drops an entry whose file reached the ceiling or is gone, and refuses to raise the total", () => {
  const fresh = mkdtempSync(join(tmpdir(), "ccnscan-filelength-"));
  try {
    writeTree(fresh, { "big.mjs": codeLines(200), "medium.mjs": codeLines(100) });
    const virgin = runFiles([fresh, "--rebaseline"]);
    assert.equal(virgin.status, 2, "a missing baseline is not a baseline: writing 200 from nothing is the reset hole #657's landing fell through");
    assert.match(virgin.stderr, /the baseline is missing|is missing, so there is no prior total/, "the refusal names the missing state");
    const unargued = runFiles([fresh, "--rebaseline", "--reset"]);
    assert.equal(unargued.status, 2, "--reset without a reason is refused");
    assert.match(unargued.stderr, /--reset needs --grew-because/);
    const wrote = runFiles([fresh, "--rebaseline", "--reset", "--grew-because", "the fixture has no baseline yet"]);
    assert.equal(wrote.status, 0, `stderr: ${wrote.stderr}`);
    assert.match(wrote.stdout, /reset: the total rises from \(no baseline\) to 200 — reason: the fixture has no baseline yet/, "the accepted raise states what it accepted");
    assert.deepEqual(JSON.parse(readFileSync(join(fresh, ".filelength-baseline.json"), "utf8")), { total: 200, "big.mjs": 200 }, "the baseline records the over-ceiling set, not the whole judged set");
  } finally {
    rmSync(fresh, { recursive: true, force: true });
  }
  const shrunk = tempTree({ "big.mjs": codeLines(100) }, { total: 200, "big.mjs": 200 });
  try {
    const dropped = runFiles([shrunk, "--rebaseline"]);
    assert.equal(dropped.status, 0, `stderr: ${dropped.stderr}`);
    assert.deepEqual(JSON.parse(readFileSync(join(shrunk, ".filelength-baseline.json"), "utf8")), { total: 0 }, "a file at the ceiling drops its entry — the entry is deleted with the growth");
    assert.match(dropped.stdout, /dropped \(at or under the ceiling now, or gone\): big\.mjs/);
  } finally {
    rmSync(shrunk, { recursive: true, force: true });
  }
  const raise = tempTree({ "big.mjs": codeLines(200), "new.mjs": codeLines(160) }, { total: 1, "big.mjs": 200 });
  try {
    const refused = runFiles([raise, "--rebaseline"]);
    assert.equal(refused.status, 2, `stdout: ${refused.stdout}\nstderr: ${refused.stderr}`);
    assert.match(refused.stderr, /the total would rise from 1 to 360/, "the ratchet is shrink-only: a rebaseline can only lower the recorded total");
    assert.deepEqual(JSON.parse(readFileSync(join(raise, ".filelength-baseline.json"), "utf8")), { total: 1, "big.mjs": 200 }, "the refused rebaseline wrote nothing");
    const raised = runFiles([raise, "--rebaseline", "--reset", "--grew-because", "a new over-ceiling file"]);
    assert.equal(raised.status, 0, `stderr: ${raised.stderr}`);
    assert.match(raised.stdout, /reset: the total rises from 1 to 360 — reason: a new over-ceiling file/, "the deliberate raise prints the totals it accepts");
    assert.match(raised.stdout, /new\.mjs: 0 → 160 \(\+160\)/, "and every entry it raises");
    assert.deepEqual(JSON.parse(readFileSync(join(raise, ".filelength-baseline.json"), "utf8")), { total: 360, "big.mjs": 200, "new.mjs": 160 }, "the raise is recorded, reviewable in the baseline diff");
  } finally {
    rmSync(raise, { recursive: true, force: true });
  }
  const rename = tempTree({ "new.mjs": codeLines(200) }, { total: 200, "old.mjs": 200 });
  try {
    const moved = runFiles([rename, "--rebaseline"]);
    assert.equal(moved.status, 0, `stderr: ${moved.stderr}`);
    assert.deepEqual(JSON.parse(readFileSync(join(rename, ".filelength-baseline.json"), "utf8")), { total: 200, "new.mjs": 200 }, "a rename at the same length is a net-zero rebaseline — allowed, the recorded total is untouched");
  } finally {
    rmSync(rename, { recursive: true, force: true });
  }
});

test("#657: the whole tree is clean under the gate's exact command, and over == baselined holds on a rebaselined tree", () => {
  const r = runFiles([".", "--files", "--baseline", ".filelength-baseline.json", "--fail"]);
  assert.equal(r.status, 0, `stdout: ${r.stdout}\nstderr: ${r.stderr}`);
  const m = censusLine(r.stdout).match(/^files=(\d+) over=(\d+) baselined=(\d+)$/);
  assert.ok(m, `the census line: ${censusLine(r.stdout)}`);
  assert.equal(Number(m[2]), Number(m[3]), `every over-ceiling file has an entry and every entry names an over-ceiling file (census: ${censusLine(r.stdout)}) — if this fails, the tree moved without a --rebaseline`);
  assert.ok(Number(m[1]) > 200, "the judged set covers the tree, not a slice");
});

test("#657: a planted over-ceiling file fails the whole-tree run and is named worst first", () => {
  const canary = join(REPO, "filelength-canary.mjs");
  writeFileSync(canary, codeLines(200));
  try {
    const r = runFiles([".", "--files", "--baseline", ".filelength-baseline.json", "--fail"]);
    assert.equal(r.status, 1, `stdout: ${r.stdout}\nstderr: ${r.stderr}`);
    assert.match(r.stdout, /filelength-canary\.mjs lines=200 ceiling=150/);
  } finally {
    rmSync(canary, { force: true });
  }
});

function tempMirror(files, opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), "ccnscan-mirror-"));
  mkdirSync(join(dir, ".github", "scripts"), { recursive: true });
  writeTree(dir, files);
  writeFileSync(join(dir, ".github", "scripts", "verify-local.sh"), readFileSync(join(REPO, ".github", "scripts", "verify-local.sh"), "utf8"));
  for (const name of opts.scanner === false ? [] : ["bin/lib/ccnscan.py"]) {
    mkdirSync(join(dir, name, ".."), { recursive: true });
    writeFileSync(join(dir, name), readFileSync(join(REPO, name), "utf8"));
  }
  const seeded = spawnSync("python3", [SCANNER, dir, "--rebaseline", "--reset", "--grew-because", "the temp mirror's first baseline"], { encoding: "utf8" });
  assert.equal(seeded.status, 0, `the temp mirror's ratchet baseline: ${seeded.stderr}`);
  spawnSync("git", ["init", "-q"], { cwd: dir });
  spawnSync("git", ["add", "-A"], { cwd: dir });
  spawnSync("git", ["-c", "user.email=g@t", "-c", "user.name=g", "commit", "-qm", "mirror"], { cwd: dir });
  return dir;
}

const runMirror = (dir, args, env = {}) =>
  spawnSync("bash", [".github/scripts/verify-local.sh", ...args], { cwd: dir, encoding: "utf8", env: { ...process.env, ...env } });

test("#657: the mirror's filelength step passes a clean tree and prints the census, and fails a planted offender — the gate's exact behavior", () => {
  const dir = tempMirror({ "app.mjs": codeLines(10) });
  try {
    const green = runMirror(dir, ["--only", "filelength"]);
    assert.equal(green.status, 0, `stdout: ${green.stdout}\nstderr: ${green.stderr}`);
    assert.match(green.stdout, /PASS filelength/);
    assert.match(green.stdout, /files=4 over=2 baselined=2/, "the copied scanner and script stay over the absolute ceiling under their recorded bounds; the tree is still green");
    writeFileSync(join(dir, "canary.mjs"), codeLines(200));
    const red = runMirror(dir, ["--only", "filelength", "--strict"]);
    assert.equal(red.status, 1, `stdout: ${red.stdout}\nstderr: ${red.stderr}`);
    assert.match(red.stdout, /FAIL filelength/);
    assert.match(red.stdout, /canary\.mjs lines=200 ceiling=150/, "the offender reaches the gate's output, not just the scanner's");
    assert.ok(!red.stdout.includes("SKIP filelength"), "a found violation is a FAIL, never a skip");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#657: a missing scanner is a failed step under --strict, never a skip (ADR-0047); a missing python3 fails with the pinned install line", () => {
  const dir = tempMirror({ "app.mjs": codeLines(10) }, { scanner: false });
  try {
    const noScanner = runMirror(dir, ["--only", "filelength", "--strict"]);
    assert.equal(noScanner.status, 1, `stdout: ${noScanner.stdout}\nstderr: ${noScanner.stderr}`);
    assert.match(noScanner.stdout, /FAIL filelength/);
    assert.ok(!noScanner.stdout.includes("SKIP filelength"), "--strict turns a missing scanner into a failure — no runner would pick the check up afterwards");
    const stubBin = mkdtempSync(join(tmpdir(), "ccnscan-path-"));
    for (const tool of ["bash", "git", "mktemp", "dirname", "mkdir", "sed", "tail"]) {
      spawnSync("ln", ["-s", spawnSync("bash", ["-c", `command -v ${tool}`], { encoding: "utf8" }).stdout.trim(), join(stubBin, tool)]);
    }
    try {
      const noPython = runMirror(dir, ["--only", "filelength", "--strict"], { PATH: stubBin });
      assert.equal(noPython.status, 1, `stdout: ${noPython.stdout}\nstderr: ${noPython.stderr}`);
      assert.match(noPython.stdout, /FAIL filelength — the step cannot run here: install python3 \(the file census is python3 and its standard library only\)/);
      assert.ok(!noPython.stdout.includes("SKIP filelength"), "the push gate runs --strict, so a push is never unverified");
    } finally {
      rmSync(stubBin, { recursive: true, force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#657: the wiring — the mirror's step, the hook's step list, test.yml, npm run gate and the gates row all carry the file ceiling", () => {
  const verify = readFileSync(resolve(REPO, ".github", "scripts", "verify-local.sh"), "utf8");
  assert.match(verify, /filelength\) step_filelength ;;/, "the dispatch arm exists");
  assert.match(verify, /python3 bin\/lib\/ccnscan\.py \. --files --baseline \.filelength-baseline\.json --fail/, "the step judges files against the committed ratchet and refuses with --fail");
  assert.match(verify, /filelength\) printf '%s\\n' "install python3 \(the file census is python3 and its standard library only\)"/, "the hint names the missing interpreter");
  const hook = readFileSync(resolve(REPO, ".githooks", "pre-push"), "utf8");
  assert.match(hook, /GATE_STEPS=\(comments secrets assertions ccn filelength complexity suite\)/, "the push gate runs the ceiling for every committer");
  assert.match(hook, /the seven blocking gates above already ran/, "the hook's fallback prose counts the gate it ran");
  const workflow = readFileSync(resolve(REPO, ".github", "workflows", "test.yml"), "utf8");
  assert.match(workflow, /verify-local\.sh --only filelength --strict/, "test.yml runs the step fail-fast and strictly");
  const pkg = JSON.parse(readFileSync(resolve(REPO, "package.json"), "utf8"));
  assert.match(pkg.scripts.gate, /--only filelength/, "npm run gate is the push gate's command");
  const gates = readFileSync(resolve(REPO, "docs", "architecture", "gates.md"), "utf8");
  assert.match(gates, /^\| `filelength` \|/m, "the gates inventory carries the row that names this suite");
});
