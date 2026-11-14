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
 * The last test is the wiring (#653): the census refuses at the mirror's `ccn`
 * step, the push gate's `GATE_STEPS`, `test.yml` and `npm run gate`, and the
 * gates inventory carries the row — so a repo that ships the scanner without a
 * caller fails here, not in a decade of green pushes.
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
  assert.match(lines[0], /^ccnscan — CCN > 10 or > 100 lines/, "the header states the ceilings it applied");
  assert.match(lines.at(-1), /^files=1 functions=1 over=0$/, "the summary line carries files, functions and over-ceiling counts");

  const ordered = run(["--all", fixture("else-if-chain")]).stdout.trimEnd().split("\n").slice(1, -1).map((l) => l.split(" ")[1]);
  assert.deepEqual(ordered, ["grade"], "a one-function fixture still prints exactly one row");
});

test("the shipped tree parses: every tracked first-party source is scanned and #622's named hotspots stay under the ceiling", () => {
  const scan = scanJson(REPO);
  assert.ok(scan.counts.files > 200, `expected the real tree to carry hundreds of sources, scanned ${scan.counts.files}`);
  assert.ok(scan.counts.functions > 3000, `expected thousands of functions, counted ${scan.counts.functions}`);

  const over = new Map(
    scan.functions.filter((f) => f.ccn > 10 || f.lines > 100).map((f) => [`${f.path}:${f.name}`, f]),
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
    /STEPS=\(deps comments secrets assertions workflows health ccn reachability complexity suite\)/,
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
  assert.match(hook, /GATE_STEPS=\(comments secrets assertions ccn complexity suite\)/, "the push gate runs the census for every committer");
  const workflow = readFileSync(resolve(REPO, ".github", "workflows", "test.yml"), "utf8");
  assert.match(workflow, /verify-local\.sh --only ccn --strict/, "test.yml runs the step fail-fast and strictly");
  const pkg = JSON.parse(readFileSync(resolve(REPO, "package.json"), "utf8"));
  assert.match(pkg.scripts.gate, /--only ccn/, "npm run gate is the push gate's command");
  const gates = readFileSync(resolve(REPO, "docs", "architecture", "gates.md"), "utf8");
  assert.match(gates, /^\| `ccn` \|/m, "the gates inventory carries the row that names this suite");
});
