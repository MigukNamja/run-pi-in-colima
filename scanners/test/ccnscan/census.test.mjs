/**
 * Seam: scanners/src/ccnscan.py — the per-function complexity census (#622), and
 * the scanners/src/ccnscanlib package its entry resolves from its own directory.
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
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extents, fnLines, fnTree, fixture, runCcnscan, runFn, scanJson } from "./helpers.mjs";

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
  const r = runCcnscan([fixture("unparseable")]);
  assert.equal(r.status, 2, `an unbalanced body must exit 2, got ${r.status}: ${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /broken\.mjs:1/, "the refusal must name the file and line that opened the body");
  assert.doesNotMatch(r.stdout, /broken/, "a refused scan prints no census — a partial census is a wrong census");
});

test("#1623: a bash quote or substitution the tokenizer cannot close is refused with path:line — never a guess at where it ended", () => {
  const REFUSED = [
    ['echo "oops\n', "broken.sh:2: unterminated double-quoted string"],
    ["echo `oops\n", "broken.sh:2: unterminated backtick substitution"],
    ["echo $(oops\n", "broken.sh:2: unterminated `${` or `$(` — no closing `)`"],
  ];
  for (const [body, needle] of REFUSED) {
    const root = mkdtempSync(join(tmpdir(), "ccnscan-unterminated-"));
    writeFileSync(join(root, "broken.sh"), `f() {\n  ${body}}\n`);
    try {
      const r = runCcnscan([root]);
      assert.equal(r.status, 2, `${body}: exit ${r.status}, expected 2 — ${r.stdout}${r.stderr}`);
      assert.ok(r.stderr.includes(needle), `${body}: stderr never named ${JSON.stringify(needle)} — got ${JSON.stringify(r.stderr)}`);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

const SKIPPED = [
  "node_modules",
  ".sandcastle",
  "harness/fixtures",
  "tmp",
  "coverage",
  "dist",
  ".venv",
  "__pycache__",
  ".repowise",
  ".ai/cezar/worktrees/run-1",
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

function gitTree() {
  const root = mkdtempSync(join(tmpdir(), "ccnscan-git-"));
  const fn = (dir, name) => {
    mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(join(root, dir, name), "function f(a) {\n  return a;\n}\n");
  };
  fn(".", "keep.mjs");
  fn("src", "tracked.mjs");
  fn("othertool", "stray.mjs");
  fn("plain", "plain.mjs");
  writeFileSync(join(root, ".gitignore"), "othertool/\n");
  const git = spawnSync("git", ["init", "-q"], { cwd: root });
  assert.equal(git.status, 0, String(git.stderr));
  return { root, fn };
}

test("#1243: a gitignored directory off the skip list is not scanned in a git tree", () => {
  const { root } = gitTree();
  try {
    const paths = scanJson(root).functions.map((f) => f.path).sort();
    assert.deepEqual(paths, ["keep.mjs", "plain/plain.mjs", "src/tracked.mjs"], "othertool/ is gitignored, so it is not the repo's");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("#1243: a root that is not a git tree still scans every directory off the skip list", () => {
  const { root } = gitTree();
  try {
    rmSync(join(root, ".git"), { recursive: true, force: true });
    const paths = scanJson(root).functions.map((f) => f.path).sort();
    assert.deepEqual(paths, ["keep.mjs", "othertool/stray.mjs", "plain/plain.mjs", "src/tracked.mjs"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
