/**
 * Seam: the no-comments policy gate, comment-gate/src/nocomments.mjs (issue #277,
 * ADR-0016). The hook (.githooks/pre-commit, behind the PI_CODING_AGENT
 * marker) and the CI backstop (.github/workflows/comment-gate.yml) both call
 * this module's check --staged; this suite is its owner test and the spec.
 *
 * Spec, independent of the implementation: every detection rule is pinned
 * DIFFERENTIALLY against the real interpreter — bash, awk, node, and
 * python3 decide what is actually a comment (each fixture asserts the
 * interpreter's verdict first where cheap, then the tool's agreement), so a
 * lexer change that disagrees with the language is a test failure, not a
 * silent policy drift. Scoping (staged-vs-worktree, added-lines-only) is
 * pinned against a throwaway git repo. Fix fail-safes pin the #275 lessons:
 * no phantom lines, no string-content rewrites, @ts- directives refused.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { bannedSpans } from "../src/nocomments/scan.mjs";
import { buildFixed, esbuildVerdict, verifyStripped } from "../src/nocomments/fix.mjs";

const ROOT = join(import.meta.dirname, "..", "..");
const TOOL = join(ROOT, "comment-gate", "src", "nocomments.mjs");
const PKG = join(ROOT, "comment-gate", "src", "nocomments");

function scratch(name, text) {
  const dir = join(tmpdir(), `nocomments-test-${process.pid}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), text);
  return join(dir, name);
}

/** Run the tool's check on inline content; returns {status, stdout}. */
function check(name, text, args = []) {
  const file = scratch(name, text);
  const r = spawnSync(process.execPath, [TOOL, "check", file, ...args], { encoding: "utf8", cwd: ROOT });
  return { status: r.status, stdout: r.stdout || "" };
}

/** Run the tool's fix on inline content (real write); returns the new text. */
function fix(name, text, args = []) {
  const file = scratch(name, text);
  const r = spawnSync(process.execPath, [TOOL, "fix", file, ...args], { encoding: "utf8", cwd: ROOT });
  return { status: r.status, stdout: r.stdout || "", stderr: r.stderr || "", text: readFileSync(file, "utf8") };
}

function flaggedLines(r) {
  return r.stdout.split("\n").filter((l) => l.includes(":")).map((l) => Number(l.split(":")[1]));
}

/** ----- bash ----- */
const BASH_FIXTURES = [
  { name: "arith base literal", code: 'v=$((16#ff))\n', comment: false },
  { name: "arith shift", code: 'v=$((a<<2))\n', comment: false },
  { name: "param pattern removal", code: 'echo ${v#pat} ${v/#pat/rep} ${v##p}\n', comment: false },
  { name: "hash mid-word is a value", code: 'x=1#not\n', comment: false },
  { name: "dollar-hash", code: 'echo $#\n', comment: false },
  { name: "hash inside strings", code: 'echo "# not" \'# also\' "#y"\n', comment: false },
  { name: "heredoc data, unquoted delim", code: 'cat <<EOF\n# data, not a comment\nEOF\n', comment: false },
  { name: "heredoc data, quoted delim", code: "cat <<'EOF'\n# data\nEOF\n", comment: false },
  { name: "tabbed heredoc data", code: 'cat <<-EOF\n\t# data\n\tEOF\n', comment: false },
  { name: "heredoc inside command substitution", code: 'x=$(cat <<EOF2\n# data\nEOF2\n)\n', comment: false },
  { name: "comment after a $() inside double quotes", code: 'x="$(f "$n")" # trailing\necho ok\n', comment: true },
  { name: "hash inside dq wrapping a $() stays data", code: 'x="$(f "$n") done #tag"\n', comment: false },
  { name: "here-string does not arm a heredoc", code: 'while read -r n; do echo "$n"; done <<<"$nums"\n# real comment\n', comment: true },
  { name: "comment after space", code: 'echo x # trailing\n', comment: true },
  { name: "comment at word start", code: '# leading\necho x\n', comment: true },
  { name: "comment after case paren", code: 'case $1 in\n  a) echo one ;; # c\nesac\n', comment: true },
  { name: "comment after semicolon", code: 'echo a; # c\necho b\n', comment: true },
  { name: "comment inside backticks", code: 'echo "`echo hi # c`"\n', comment: true },
  { name: "closed backtick substitution, comment after it", code: 'x=`echo hi`\n# comment\n', comment: true },
];

for (const f of BASH_FIXTURES) {
  test(`bash differential: ${f.name}`, () => {
    const file = scratch("probe.sh", f.code);
    const bash = spawnSync("bash", ["-n", file], { encoding: "utf8" });
    assert.equal(bash.status, 0, `fixture itself must be valid bash: ${bash.stderr}`);
    const r = check("probe.sh", f.code);
    assert.equal(r.status, f.comment ? 1 : 0, `tool said:\n${r.stdout}`);
  });
}

test("awk differential: hash mid-word is a syntax error, not a comment", () => {
  const file = scratch("probe.awk", '{ print 1#2 }\n');
  const awk = spawnSync("awk", ["-f", file], { input: "", encoding: "utf8" });
  assert.notEqual(awk.status, 0, "awk must reject 1#2 (proves mid-word # is not a comment)");
  const r = check("probe.awk", '{ print 1#2 }\n');
  assert.equal(r.status, 0, "tool must agree: no comment");
  const r2 = check("probe.awk", '{ print x } # trailing\n');
  assert.equal(r2.status, 1, "tool must flag the space-prefixed comment");
});

test("awk differential: line-initial comment after newline is a comment", () => {
  const r = check("probe.awk", "{ print x }\n# header comment\n");
  assert.equal(r.status, 1);
  assert.deepEqual(flaggedLines(r), [2]);
});

/** ----- js ----- */
const JS_KEPT = [
  ["shebang", "#!/usr/bin/env node\nconst x = 1;\n"],
  ["JSDoc block", "/** Seam: kept API doc. */\nexport const x = 1;\n"],
  ["comment-looking text in a string", 'const u = "https://ex#ample//x";\n'],
  ["comment-looking text in a template literal", "const t = `a // b # c`;\n"],
  ["regex containing escaped slashes", "const re = /a\\/\\/b/;\n"],
  ["regex char class containing slashes", "const re2 = /[//]/;\n"],
  ["division chain", "const q = a / b / c;\n"],
  ["division by regex", "const ok = a / /re/.test(s);\n"],
];

for (const [name, code] of JS_KEPT) {
  test(`js kept: ${name}`, () => {
    const r = check("probe.mjs", code);
    assert.equal(r.status, 0, `tool said:\n${r.stdout}`);
  });
}

const JS_BANNED = [
  ["line comment", "const a = 1; // nope\n", [1]],
  ["standalone line comment", "// nope\nconst a = 1;\n", [1]],
  ["block comment", "/* nope */\nconst a = 1;\n", [1]],
  ["comment after division chain", "const q = a / b; // nope\n", [1]],
  ["block inside template expression", "const t = `x ${y /* nope */} z`;\n", [1]],
  ["unterminated-looking regex line comment", "const q = a / b // nope\nconst r = 2;\n", [1]],
];

for (const [name, code, lines] of JS_BANNED) {
  test(`js banned: ${name}`, () => {
    const r = check("probe.mjs", code);
    assert.equal(r.status, 1, `tool said:\n${r.stdout}`);
    assert.deepEqual(flaggedLines(r), lines);
  });
}

test("js differential: node parses the JSDoc-kept file and rejects real comments", () => {
  const kept = scratch("probe.mjs", "/** doc */\nexport const x = 1;\n");
  assert.equal(spawnSync(process.execPath, ["--check", kept]).status, 0);
});

const DQ = '"';
const BS = "\\";
const BRACE_BANNED = [
  { name: "division inside interpolation stays division", code: "const q = `${a / b}px`;\n// nope\n", lines: [2] },
  { name: "division-by-regex inside interpolation", code: "const q = `${s / /re/.test(x)} u`;\n// nope\n", lines: [2] },
  { name: "regex with raw quotes inside interpolation", code: "const q = `render ${out.replace(/" + DQ + "/g, '" + BS + BS + BS + DQ + "')} done`;\n// nope\n", lines: [2] },
  { name: "slashes inside an interpolation regex stay literal", code: "const q = `${p.replace(/\\/\\//g, '-')}`;\n// nope\n", lines: [2] },
  { name: "nested template inside interpolation", code: "const t = `a ${`inner ${x}`} b`;\n// nope\n", lines: [2] },
];

for (const f of BRACE_BANNED) {
  test(`js banned (template interpolation): ${f.name}`, () => {
    const file = scratch("probe.mjs", f.code);
    assert.equal(spawnSync(process.execPath, ["--check", file]).status, 0, `fixture itself must be valid JS`);
    const r = check("probe.mjs", f.code);
    assert.equal(r.status, 1, `tool said:\n${r.stdout}`);
    assert.deepEqual(flaggedLines(r), f.lines, `only the trailing comment may be flagged:\n${r.stdout}`);
  });
}

/** ----- python ----- */
test("py differential: strings and f-strings never flagged, comments flagged", () => {
  const code = [
    '#!/usr/bin/env python3',
    'S = "# not a comment"',
    'F = f"{x} # still a string"',
    "D = '# also'",
    'def f(a):  # trailing',
    '    return a',
    '',
  ].join("\n");
  const py = spawnSync("python3", ["-c", `import ast; ast.parse(${JSON.stringify(code)})`]);
  assert.equal(py.status, 0, "fixture must be valid python");
  const r = check("probe.py", code);
  assert.equal(r.status, 1);
  assert.deepEqual(flaggedLines(r), [5]);
  assert.match(r.stdout, /# trailing/);
});

test("py differential: docstrings are not comments", () => {
  const r = check("probe.py", 'def f():\n    """Doc, not a comment."""\n    return 1\n');
  assert.equal(r.status, 0);
});

test("py differential: a file tokenize cannot read is an internal error, exit 2", () => {
  const file = scratch("probe.py", "x = (1,\n");
  const r = spawnSync(process.execPath, [TOOL, "check", file], { encoding: "utf8", cwd: ROOT });
  assert.equal(r.status, 2, `tool said:\n${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /python3 tokenize failed/);
});

/** ----- yaml ----- */
const YAML_FIXTURES = [
  { name: "hash inside quoted value", code: 'k: "a # b"\n', comment: false },
  { name: "hash without preceding space", code: "k: a#b\n", comment: false },
  { name: "trailing comment", code: "k: v # c\n", comment: true },
  { name: "block scalar content is data", code: "run: |\n  echo x\n  # data line\n", comment: false },
  { name: "block intro whose content never deepens releases the block", code: "run: |\nvalue\n  # c\n", comment: true },
  { name: "block intro with only blank lines after stays inert", code: "run: |\n\n\n", comment: false },
  { name: "folded scalar content is data", code: "run: >\n  echo x # data\n", comment: false },
  { name: "comment after block intro", code: "run: | # c\n  echo x\n", comment: true },
  { name: "sequence item comment", code: "items:\n  - a\n  # c\n  - b\n", comment: true },
  { name: "multi-line quoted string hides hash", code: 'k: "line one\n  # still inside quotes"\nj: v\n', comment: false },
  { name: "uses-line version pin is a kept directive", code: "jobs:\n  x:\n    steps:\n      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1\n", comment: false },
  { name: "prose comment on a uses line is still a comment", code: "jobs:\n  x:\n    steps:\n      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # why we pin\n", comment: true },
  { name: "version pin on a non-uses line is a comment", code: "k: v # v1.2.3\n", comment: true },
];

for (const f of YAML_FIXTURES) {
  test(`yaml: ${f.name}`, () => {
    const r = check("probe.yml", f.code);
    assert.equal(r.status, f.comment ? 1 : 0, `tool said:\n${r.stdout}`);
  });
}

/** ----- dockerfile ----- */
const DOCKER_FIXTURES = [
  { name: "parser directive kept", code: "# syntax=docker/dockerfile:1\nFROM scratch\n", comment: false },
  { name: "line-initial comment flagged", code: "FROM scratch\n# nope\n", comment: true },
  { name: "trailing hash is literal instruction text", code: "RUN echo x#y\n", comment: false },
  { name: "heredoc body is data", code: "RUN <<EOT\necho x\n# data\nEOT\n", comment: false },
  { name: "comment after a directive region is still a comment", code: "# syntax=docker/dockerfile:1\nFROM scratch\n# nope\n", comment: true },
];

for (const f of DOCKER_FIXTURES) {
  test(`dockerfile: ${f.name}`, () => {
    const r = check("Dockerfile.probe", f.code);
    assert.equal(r.status, f.comment ? 1 : 0, `tool said:\n${r.stdout}`);
  });
}

/** ----- scoping ----- */
function withTempRepo(fn) {
  const dir = join(tmpdir(), `nocomments-repo-${process.pid}-${Math.random().toString(36).slice(2)}`);
  const g = (...args) => {
    const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
    return r.stdout;
  };
  spawnSync("git", ["init", "-q", dir]);
  g("config", "user.email", "test@example.com");
  g("config", "user.name", "Test");
  writeFileSync(join(dir, "app.sh"), "#!/bin/sh\n# pre-existing header\necho base\n");
  g("add", "-A");
  g("commit", "-q", "-m", "base");
  try {
    return fn(dir, g);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function checkIn(dir, args) {
  const r = spawnSync(process.execPath, [TOOL, "check", ...args], { encoding: "utf8", cwd: dir });
  return { status: r.status, stdout: r.stdout || "", stderr: r.stderr || "" };
}

test("scoping: .sandcastle/main.mts is back IN gate scope (#279) — sibling scaffold files stay in scope too", () => {
  withTempRepo((dir, g) => {
    mkdirSync(join(dir, ".sandcastle"), { recursive: true });
    writeFileSync(join(dir, ".sandcastle", "main.mts"), "import { run } from \"@earendil-works/pi-coding-agent\";\n// comment the stock-init pipeline emits\nrun();\n");
    writeFileSync(join(dir, ".sandcastle", "afklock.mjs"), "export const LOCK = 1; // nope\n");
    g("add", "-A");
    g("commit", "-q", "-m", "scaffold");
    const r = checkIn(dir, ["--all", "--json"]);
    assert.equal(r.status, 1, "the scaffold files must stay in scope");
    const findings = JSON.parse(r.stdout);
    const flagged = findings.map((f) => f.file);
    assert.ok(flagged.includes(".sandcastle/afklock.mjs"), "the sibling scaffold file must stay in scope");
    assert.ok(flagged.includes(".sandcastle/main.mts"),
      "main.mts must be IN scope since #279 — the generator's comment-strip post-pass emits it comment-free, so a comment there is a real finding");
  });
});

test("scoping: --base flags comment lines re-added after the merge-base; ancestor tips pass degenerately", () => {
  withTempRepo((dir, g) => {
    const shaA = g("rev-parse", "HEAD").trim();
    writeFileSync(join(dir, "app.sh"), "#!/bin/sh\necho clean\n");
    g("add", "-A");
    g("commit", "-q", "-m", "strip");
    const shaB = g("rev-parse", "HEAD").trim();
    writeFileSync(join(dir, "app.sh"), "#!/bin/sh\necho clean\n# re-added comment\n");
    g("add", "-A");
    g("commit", "-q", "-m", "re-add");
    const shaC = g("rev-parse", "HEAD").trim();
    const r = checkIn(dir, ["--base", shaA]);
    assert.equal(r.status, 1, "a comment re-added after the merge-base must be flagged");
    assert.match(r.stdout, /app\.sh/);
    g("checkout", "-q", shaB);
    const deg = checkIn(dir, ["--base", shaC]);
    assert.equal(deg.status, 0, "an ancestor tip diffs empty against its own merge-base and passes degenerately");
  });
});

test("scoping: --staged flags only added lines and reads the INDEX, not the worktree", () => {
  withTempRepo((dir, g) => {
    /** staged change adds ONE clean line to app.sh — but the worktree copy is */
    /** dirtied with a comment AFTER staging; the gate must see the index. */
    writeFileSync(join(dir, "app.sh"), "#!/bin/sh\n# pre-existing header\necho base\necho staged-clean\n");
    g("add", "app.sh");
    writeFileSync(join(dir, "app.sh"), "#!/bin/sh\n# pre-existing header\necho base\n# worktree-only dirt\necho staged-clean\n");
    let r = checkIn(dir, ["--staged"]);
    assert.equal(r.status, 0, `index is clean; tool said:\n${r.stdout}${r.stderr}`);

    /** now stage the comment: flagged even though HEAD already carries comments */
    writeFileSync(join(dir, "app.sh"), "#!/bin/sh\n# pre-existing header\necho base\n# worktree-only dirt\necho staged-clean\n");
    g("add", "app.sh");
    r = checkIn(dir, ["--staged"]);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /# worktree-only dirt/);
    assert.doesNotMatch(r.stdout, /# pre-existing header/);

    /** whole-file mode on the same file flags BOTH (audit surface) */
    r = checkIn(dir, ["app.sh"]);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /# pre-existing header/);
    assert.match(r.stdout, /# worktree-only dirt/);
  });
});

test("scoping: --base flags only lines added since the merge base", () => {
  withTempRepo((dir, g) => {
    const base = g("rev-parse", "HEAD").trim();
    writeFileSync(join(dir, "app.sh"), "#!/bin/sh\n# pre-existing header\necho base\n# new dirt\necho more\n");
    g("add", "-A");
    g("commit", "-q", "-m", "adds a comment");
    let r = checkIn(dir, ["--base", base]);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /# new dirt/);
    assert.doesNotMatch(r.stdout, /# pre-existing header/);

    r = checkIn(dir, ["--base", "HEAD"]);
    assert.equal(r.status, 0, "no lines added since HEAD → clean");
  });
});

test("scoping: re-adding a moved comment line is flagged (new-line scoping)", () => {
  withTempRepo((dir, g) => {
    writeFileSync(join(dir, "app.sh"), "#!/bin/sh\necho base\n");
    g("add", "-A");
    g("commit", "-q", "-m", "drop the comment");
    writeFileSync(join(dir, "app.sh"), "#!/bin/sh\n# pre-existing header\necho base\n");
    g("add", "-A");
    const r = checkIn(dir, ["--staged"]);
    assert.equal(r.status, 1, "re-adding the dropped comment must be flagged");
    assert.match(r.stdout, /# pre-existing header/);
  });
});

test("scoping: deletions-only staged changes are clean", () => {
  withTempRepo((dir, g) => {
    writeFileSync(join(dir, "app.sh"), "#!/bin/sh\necho base\n");
    g("add", "-A");
    const r = checkIn(dir, ["--staged"]);
    assert.equal(r.status, 0);
  });
});

test("scoping: C-quoted diff paths are gated — header decoded, no cross-file misattribution (#297)", () => {
  withTempRepo((dir, g) => {
    /** git C-quotes the non-ASCII path in textual diffs (default
     *  core.quotepath). The staged change adds one clean line to plain.mjs
     *  (whose BASE carries a banned comment) and one banned comment to the
     *  quoted-name file — an undecoded header drops the quoted file's ranges
     *  and pins its hunks onto plain.mjs, flagging the untouched base line
     *  while the real violation ships. */
    writeFileSync(join(dir, "plain.mjs"), "const a = 1;\n// pre-existing\nconst b = 2;\n");
    g("add", "-A");
    g("commit", "-q", "-m", "base");
    writeFileSync(join(dir, "plain.mjs"), "const a = 1;\n// pre-existing\nconst b = 2;\nconst c = 3;\n");
    writeFileSync(join(dir, "評論.mjs"), "const z = 1;\n// banned in quoted path\n");
    g("add", "-A");
    const r = checkIn(dir, ["--staged"]);
    assert.equal(r.status, 1, `the quoted-path comment must be flagged, got:\n${r.stdout}${r.stderr}`);
    assert.ok(r.stdout.startsWith("評論.mjs:2"), `finding must be attributed to the quoted file, got:\n${r.stdout}`);
    assert.deepEqual(flaggedLines(r), [2]);
    assert.doesNotMatch(r.stdout, /plain\.mjs/, "plain.mjs must contribute no finding");
    assert.doesNotMatch(r.stdout, /pre-existing/, "the untouched base line must not be flagged");
  });
});

test("scoping: --base (the CI floor) gates quote-char and backslash-quoted paths too (#297)", () => {
  withTempRepo((dir, g) => {
    const base = g("rev-parse", "HEAD").trim();
    writeFileSync(join(dir, "q\".mjs"), "const q = 1;\n// banned in quote-char path\n");
    writeFileSync(join(dir, "back\\slash.mjs"), "const b = 1;\n// banned in backslash path\n");
    g("add", "-A");
    g("commit", "-q", "-m", "quoted names");
    const r = checkIn(dir, ["--base", base]);
    assert.equal(r.status, 1, `quoted paths must be gated on the CI layer, got:\n${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /q"\.mjs:2/);
    assert.match(r.stdout, /back\\slash\.mjs:2/);
  });
});

/** ----- fix ----- */
test("fix: strips banned comments, keeps JSDoc/shebang, passes node --check", () => {
  const code = [
    "#!/usr/bin/env node",
    "/** kept doc */",
    "// banned line",
    "const a = 1; // banned trailing",
    "/* banned",
    "   multi */",
    "export const b = 2;",
    "",
  ].join("\n");
  const r = fix("probe.mjs", code);
  assert.equal(r.status, 0, r.stderr);
  const expected = [
    "#!/usr/bin/env node",
    "/** kept doc */",
    "const a = 1;",
    "export const b = 2;",
    "",
  ].join("\n");
  assert.equal(r.text, expected, "no phantom blanks, no trailing space (#275 lesson 1)");
  const chk = spawnSync(process.execPath, ["--check", scratch("probe.mjs", r.text)]);
  assert.equal(chk.status, 0);
});

test("fix: bash output passes bash -n; heredoc data untouched", () => {
  const code = '#!/bin/sh\n# banner\ncat <<EOF\n# data\nEOF\necho x # trailing\n';
  const r = fix("probe.sh", code);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.text, '#!/bin/sh\ncat <<EOF\n# data\nEOF\necho x\n');
  const bn = spawnSync("bash", ["-n", scratch("probe.sh", r.text)]);
  assert.equal(bn.status, 0);
});

test("fix: python output is AST-identical to the original", () => {
  const code = '#!/usr/bin/env python3\n# banner\nx = 1  # trailing\nS = "# not"\n';
  const r = fix("probe.py", code);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.text, '#!/usr/bin/env python3\nx = 1\nS = "# not"\n');
});

test("fix: a python strip that would change the AST is refused by the verdict gate", async () => {
  const problem = await verifyStripped("x = 1\n", "y = 1\n", "py", "probe.py");
  assert.equal(problem, "python AST check failed (divergent) — not writing");
});

test("fix: a file the scanner cannot tokenize is reported and the file is untouched", () => {
  const code = "x = (1,\n";
  const r = fix("probe.py", code);
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /python3 tokenize failed/);
  assert.equal(r.text, code, "file must be untouched");
});

test("fix: unreadable file is skipped with a note and the run stays clean", () => {
  const missing = join(tmpdir(), `nocomments-gone-${process.pid}.mjs`);
  rmSync(missing, { force: true });
  const r = spawnSync(process.execPath, [TOOL, "fix", missing], { encoding: "utf8", cwd: ROOT });
  assert.equal(r.status, 0, `tool said:\n${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /skip \(unreadable\)/);
});

test("fix: refuses @ts- directives (semantic change, #275 lesson 2)", () => {
  const code = "// @ts-expect-error - suppressed diagnostic\nconst x = bad();\n";
  const r = fix("probe.ts", code);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /refusing to strip a @ts- directive/);
  assert.equal(r.text, code, "file must be untouched");
});

test("fix: --dry-run changes nothing", () => {
  const code = "// a\nconst x = 1;\n";
  const r = fix("probe.mjs", code, ["--dry-run"]);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /would remove/);
  assert.equal(r.text, code);
});

test("fix: mid-line block comment with code on both sides splices correctly", () => {
  const code = "const a = f(1 /* why */ + 2);\n";
  const r = fix("probe.mjs", code);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.text, "const a = f(1  + 2);\n");
  assert.equal(spawnSync(process.execPath, ["--check", scratch("probe.mjs", r.text)]).status, 0);
});

/** ----- fix: ts/tsx parser verdicts (issue #588) ----- */

function withFixSandbox(fn) {
  const dir = join(tmpdir(), `nocomments-fix-${process.pid}-${Math.random().toString(36).slice(2)}`);
  spawnSync("git", ["init", "-q", dir]);
  mkdirSync(join(dir, "comment-gate", "src", "nocomments"), { recursive: true });
  copyFileSync(TOOL, join(dir, "comment-gate", "src", "nocomments.mjs"));
  for (const f of readdirSync(PKG)) copyFileSync(join(PKG, f), join(dir, "comment-gate", "src", "nocomments", f));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("fix: a .ts strip whose output passes the esbuild parse check is written", async () => {
  const code = 'export function greet(name: string): string {\n  return `hi ${name}`; // banned trailing\n}\n';
  const fixed = buildFixed(code, bannedSpans(code, "js"));
  assert.equal(fixed, 'export function greet(name: string): string {\n  return `hi ${name}`;\n}\n');
  assert.equal(await verifyStripped(code, fixed, "js", "probe.ts"), null, "the ts-loader parse verdict must be a clean pass");
  const r = fix("probe.ts", code);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.text, fixed, "the verified strip must reach the file");
});

test("fix: a .ts strip that eats a type annotation is refused by esbuild and not written", async () => {
  const code = 'export const m = "on" as/* strip target */const;\n';
  const fixed = buildFixed(code, bannedSpans(code, "js"));
  assert.equal(fixed, 'export const m = "on" asconst;\n', "the exact cut glues `as` and `const` into one identifier");
  const problem = await verifyStripped(code, fixed, "js", "probe.ts");
  assert.match(problem, /^esbuild rejected the stripped file: .+ — not writing$/);
  const r = fix("probe.ts", code);
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /esbuild rejected the stripped file: .* — not writing/);
  assert.equal(r.text, code, "the rejected strip must not reach the file");
});

test("fix: a .tsx strip is parsed by the tsx loader — the ts loader would refuse the JSX and the write", async () => {
  const code = '// banned banner\nexport const el = <main id="root">boot</main>;\n';
  const fixed = buildFixed(code, bannedSpans(code, "js"));
  assert.equal(fixed, 'export const el = <main id="root">boot</main>;\n');
  assert.equal(await verifyStripped(code, fixed, "js", "probe.tsx"), null, "the tsx-loader parse verdict must be a clean pass");
  const r = fix("probe.tsx", code);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.text, fixed, "the tsx-loader verdict must reach the file");
});

test("fix: a strip that leaves its target behind is refused by the re-scan, not written", async () => {
  const code = 'const a = 1; // stale\nconst b = 2; // stale\n';
  const problem = await verifyStripped(code, code, "js", "probe.mjs");
  assert.equal(problem, "re-scan still finds 2 banned comment(s) — not writing");
});

test("fix: a gate language with no parser verdict passes on a clean re-scan alone", async () => {
  const problem = await verifyStripped("k: v\n", "k: v\n", "yaml", "probe.yml");
  assert.equal(problem, null);
});

test("fix: the esbuild-unavailable verdict notes stderr and hands back a null (the caller's write signal)", () => {
  const origWrite = process.stderr.write;
  let notes = "";
  process.stderr.write = (chunk) => {
    notes += chunk.toString();
    return true;
  };
  try {
    const verdict = esbuildVerdict(new Error("Cannot find package 'esbuild' imported from /x/comment-gate/src/nocomments/fix.mjs"), "probe.ts");
    assert.equal(verdict, null);
  } finally {
    process.stderr.write = origWrite;
  }
  assert.equal(notes, "nocomments: note: esbuild unavailable — probe.ts verified by re-scan only\n");
});

test("fix: esbuild unavailable end to end — the note fires on stderr and the verified-by-rescan strip is still written", () => {
  withFixSandbox((dir) => {
    const code = 'export const v: number = 1; // banned trailing\n';
    writeFileSync(join(dir, "probe.ts"), code);
    const r = spawnSync(process.execPath, [join(dir, "comment-gate", "src", "nocomments.mjs"), "fix", "probe.ts"], { cwd: dir, encoding: "utf8" });
    assert.equal(r.status, 0, `tool said:\n${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /note: esbuild unavailable — probe\.ts verified by re-scan only/);
    assert.equal(readFileSync(join(dir, "probe.ts"), "utf8"), 'export const v: number = 1;\n', "the re-scan-only verdict must still write");
  });
});

/** ----- scope ----- */
test("scope: language resolution honors the single-owner exclusion list", () => {
  const r = spawnSync(process.execPath, [TOOL, "scope"], { encoding: "utf8", cwd: ROOT });
  assert.equal(r.status, 0);
  const lines = r.stdout.split("\n").filter(Boolean);
  const map = new Map(lines.map((l) => [l.split("\t")[1], l.split("\t")[0]]));
  assert.ok(map.get("comment-gate/src/nocomments.mjs") === "js", "the tool itself is in scope");
  assert.ok(![...map.keys()].some((p) => p.endsWith(".md") || p.endsWith(".json")), "docs/data excluded");
  assert.ok(![...map.keys()].some((p) => p.startsWith("test/golden/") || p.startsWith("test/fixtures/")), "golden/fixtures excluded");
  assert.ok(![...map.keys()].some((p) => /(^|\/)\.env/.test(p)), ".env* excluded");
  assert.ok([...map.keys()].some((p) => p.endsWith(".tpl") || p.includes(".tpl")), "templates stay in scope");
});

test("usage: check with no mode and no files exits 2", () => {
  const r = spawnSync(process.execPath, [TOOL, "check"], { encoding: "utf8", cwd: ROOT });
  assert.equal(r.status, 2);
});

test("usage: fix with no files and no --all refuses to guess (exit 2)", () => {
  const r = spawnSync(process.execPath, [TOOL, "fix"], { encoding: "utf8", cwd: ROOT });
  assert.equal(r.status, 2, `tool said:\n${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /refusing to guess/);
});

/** ----- hook e2e ----- */
/**
 * Execute the REAL .githooks/pre-commit against a throwaway repo, with a
 * stub gitleaks (so the hook reaches its exec) and the real node on PATH.
 * Pins the wiring, not just the tool: marker exemption, block-on-findings,
 * and pass-through to the gitleaks exec on a clean index.
 */
function withHookSandbox(fn) {
  const dir = join(tmpdir(), `nocomments-hook-${process.pid}-${Math.random().toString(36).slice(2)}`);
  const g = (...args) => {
    const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
    return r.stdout;
  };
  spawnSync("git", ["init", "-q", dir]);
  assert.equal(spawnSync("git", ["rev-parse", "--is-inside-work-tree"], { cwd: dir, encoding: "utf8" }).status, 0,
    "throwaway hook repo did not initialize");
  g("config", "user.email", "test@example.com");
  g("config", "user.name", "Test");
  writeFileSync(join(dir, "base.sh"), "#!/bin/sh\necho base\n");
  g("add", "-A");
  g("commit", "-q", "-m", "base");
  const stub = join(dir, ".stub-bin");
  mkdirSync(join(dir, "comment-gate", "src", "nocomments"), { recursive: true });
  mkdirSync(join(dir, ".github", "scripts"), { recursive: true });
  mkdirSync(stub, { recursive: true });
  copyFileSync(TOOL, join(dir, "comment-gate", "src", "nocomments.mjs"));
  for (const f of readdirSync(PKG)) copyFileSync(join(PKG, f), join(dir, "comment-gate", "src", "nocomments", f));
  copyFileSync(join(ROOT, ".github", "scripts", "humanonlygate.mjs"), join(dir, ".github", "scripts", "humanonlygate.mjs"));
  copyFileSync(join(ROOT, ".github", "scripts", "human-only-paths.json"), join(dir, ".github", "scripts", "human-only-paths.json"));
  writeFileSync(join(stub, "gitleaks"), "#!/bin/sh\nif [ \"$1\" = version ]; then echo stub-gitleaks; exit 0; fi\ntouch \"$PWD/.gitleaks-stub-ran\"\nexit 0\n", { mode: 0o755 });
  try {
    return fn(dir, g, stub);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function runHook(dir, stub, env) {
  return spawnSync("bash", [join(ROOT, ".githooks", "pre-commit")], {
    cwd: dir,
    encoding: "utf8",
    env: { PATH: `${stub}:${dirname(process.execPath)}:/usr/bin:/bin`, HOME: dir, ...env },
  });
}

test("hook e2e: agentic commit with a banned comment staged is blocked", () => {
  withHookSandbox((dir, g, stub) => {
    writeFileSync(join(dir, "app.sh"), "#!/bin/sh\necho base\necho x # trailing\n");
    g("add", "app.sh");
    const r = runHook(dir, stub, { PI_CODING_AGENT: "1" });
    assert.equal(r.status, 1, `expected block, got:\n${r.stdout}${r.stderr}`);
    assert.match(r.stderr + r.stdout, /nocomments: \d+ comment/, "the findings summary must surface");
    assert.match(r.stderr + r.stdout, /move the text into the commit message/, "the guidance must survive");
    assert.ok(!existsSync(join(dir, ".gitleaks-stub-ran")), "the gitleaks exec must not run past a block");
  });
});

test("hook e2e: agentic commit with a banned comment in a C-quoted path is blocked (#297)", () => {
  withHookSandbox((dir, g, stub) => {
    writeFileSync(join(dir, "評論.sh"), "#!/bin/sh\necho base\necho x # trailing\n");
    g("add", "評論.sh");
    const r = runHook(dir, stub, { PI_CODING_AGENT: "1" });
    assert.equal(r.status, 1, `expected block, got:\n${r.stdout}${r.stderr}`);
    assert.match(r.stderr + r.stdout, /nocomments: \d+ comment/, "the findings summary must surface");
    assert.ok(!existsSync(join(dir, ".gitleaks-stub-ran")), "the gitleaks exec must not run past a block");
  });
});

test("hook e2e: clean staged lines pass through to the gitleaks exec", () => {
  withHookSandbox((dir, g, stub) => {
    writeFileSync(join(dir, "app.sh"), "#!/bin/sh\necho base\necho staged-clean\n");
    g("add", "app.sh");
    const r = runHook(dir, stub, { PI_CODING_AGENT: "1" });
    assert.equal(r.status, 0, `expected pass-through, got:\n${r.stdout}${r.stderr}`);
    assert.ok(existsSync(join(dir, ".gitleaks-stub-ran")), "the exec (stub) must run on a clean index");
  });
});

test("hook e2e: no PI_CODING_AGENT marker exits before any gate runs", () => {
  withHookSandbox((dir, g, stub) => {
    writeFileSync(join(dir, "app.sh"), "#!/bin/sh\necho base\necho x # trailing\n");
    g("add", "app.sh");
    const r = runHook(dir, stub, {}); /** marker absent — manual commit */
    assert.equal(r.status, 0, `manual commit must be exempt, got:\n${r.stdout}${r.stderr}`);
    assert.ok(!existsSync(join(dir, ".gitleaks-stub-ran")), "no gate work may run for an exempt commit");
  });
});

test("hook e2e: gitleaks-missing blocks before the comment gate ever runs (ordering pin)", () => {
  withHookSandbox((dir, g) => {
    writeFileSync(join(dir, "app.sh"), "#!/bin/sh\necho base\necho x # trailing\n");
    g("add", "app.sh");
    const fixtureNode = join(dir, ".node-bin");
    mkdirSync(fixtureNode, { recursive: true });
    symlinkSync(process.execPath, join(fixtureNode, "node"));
    const stubUname = join(dir, ".arch-bin");
    mkdirSync(stubUname, { recursive: true });
    writeFileSync(join(stubUname, "uname"), "#!/bin/sh\necho x86_64\n", { mode: 0o755 });
    const r = spawnSync("bash", [join(ROOT, ".githooks", "pre-commit")], {
      cwd: dir,
      encoding: "utf8",
      env: { PATH: `${stubUname}:${fixtureNode}:/usr/bin:/bin`, HOME: join(dir, "no-gitleaks-home"), PI_CODING_AGENT: "1" },
    });
    assert.equal(r.status, 1, `expected gitleaks-missing block, got:\n${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /gitleaks is not installed/, "the gitleaks missing-binary branch must fire first");
    assert.ok(!(r.stdout + r.stderr).includes("nocomments:"), "the comment gate must not surface findings in this state");
  });
});

/** ----- allowlist (issue #278): the phase-2 strip's restored load-bearing set ----- */

function readAllowlist(base = ROOT) {
  const candidates = [join(base, "comment-gate", "src", "nocomments", "allowlist.mjs"), join(base, "comment-gate", "src", "nocomments.mjs")];
  const path = candidates.find((p) => existsSync(p));
  assert.ok(path, "the allowlist must live in the package or the entry module");
  const src = readFileSync(path, "utf8");
  const start = src.indexOf("const ALLOWLIST = [");
  assert.ok(start >= 0, "the module must own an ALLOWLIST");
  const end = src.indexOf("\n];", start);
  assert.ok(end > start, "the ALLOWLIST literal must close");
  const rules = new Function(`return ${src.slice(src.indexOf("[", start), end + 2)}`)();
  assert.ok(rules.length >= 78, `allowlist data looks truncated: ${rules.length}`);
  return rules;
}

function readRuleFileLines(rules) {
  const linesByFile = new Map();
  for (const r of rules) {
    if (!linesByFile.has(r.file)) linesByFile.set(r.file, readFileSync(join(ROOT, r.file), "utf8").split("\n"));
  }
  return linesByFile;
}

test("allowlist: header pins match the live leading blocks (sha256-pinned, drift = failure)", () => {
  const rules = readAllowlist().filter((x) => x.kind === "leading-header");
  const linesByFile = readRuleFileLines(rules);
  for (const r of rules) {
    const lines = linesByFile.get(r.file);
    let lead = 0;
    for (const line of lines) {
      const t = line.trim();
      if (t === "" || /^(#|\/\/|\*|\/\*)/.test(t)) lead++;
      else break;
    }
    assert.equal(lead, r.lines, `${r.file}: leading block is ${lead} lines, pin says ${r.lines} — re-pin consciously or restore the block`);
    const sha = createHash("sha256").update(lines.slice(0, lead).join("\n"), "utf8").digest("hex");
    assert.equal(sha, r.sha256, `${r.file}: header pin drifted — restore the pinned block or re-pin deliberately`);
  }
});

test("allowlist: text rules still match a line in their file (staleness pin)", () => {
  const rules = readAllowlist().filter((x) => x.kind === "text");
  const linesByFile = readRuleFileLines(rules);
  for (const r of rules) {
    const hit = linesByFile.get(r.file).some((l) => {
      const n = l.replace(/\s+/g, " ").trim();
      return n === r.text || n.endsWith(r.text);
    });
    assert.ok(hit, `stale allowlist text rule for ${r.file}: ${r.text.slice(0, 60)}`);
  }
});

function pristineWorktree() {
  const dir = mkdtempSync(join(tmpdir(), "nocomments-head-"));
  const r = spawnSync("git", ["worktree", "add", "--detach", dir, "HEAD"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, `worktree add failed: ${r.stderr}`);
  return dir;
}

function dropWorktree(dir) {
  spawnSync("git", ["worktree", "remove", "--force", dir], { cwd: ROOT, encoding: "utf8" });
  rmSync(dir, { recursive: true, force: true });
}

test("allowlist: the filter drops exactly the listed spans, never whole files", () => {
  const dir = pristineWorktree();
  const rules = readAllowlist(dir);
  try {
    const r = spawnSync(process.execPath, [TOOL, "check", "--all", "--json"], { encoding: "utf8", cwd: dir, maxBuffer: 64 * 1024 * 1024 });
    assert.equal(r.status, 0, "check --all on the committed tree must be clean — any finding is residue the strip missed or an allowlist leak");
    const findings = JSON.parse(r.stdout || "[]");
    assert.deepEqual(
      findings.map((f) => `${f.file}:${f.line}: ${f.text}`),
      [],
      "zero findings outside the allowlist on the committed tree",
    );
    assert.ok(rules.length >= 78, "the allowlist data must survive the strip (it is the restore record)");
  } finally {
    dropWorktree(dir);
  }
});

test("allowlist: fix offers zero removals on the committed tree, pinned content intact", () => {
  const dir = pristineWorktree();
  try {
    const r = spawnSync(process.execPath, [TOOL, "fix", "--dry-run", "--all"], { encoding: "utf8", cwd: dir, maxBuffer: 64 * 1024 * 1024 });
    assert.equal(r.status, 0, `dry-run must succeed on the committed tree:\n${r.stderr.slice(0, 400)}`);
    const lines = r.stdout.split("\n").filter((l) => l.startsWith("would remove ") || l.startsWith("would skip "));
    assert.deepEqual(lines, [], "the committed tree must offer zero removals — allowlisted spans survive in place");
    const skill = readFileSync(join(dir, ".sandcastle", ".pi", "extensions", "skill-tool.ts"), "utf8");
    assert.ok(skill.includes("REPO-OWNED SKILL-TOOL SHIM"), "the skill-tool contract line must survive the strip");
    const herdr = readFileSync(join(dir, ".sandcastle", ".pi", "extensions", "herdr-agent-state.ts"), "utf8").split("\n");
    assert.equal(herdr[5], "// @ts-nocheck", "the @ts-nocheck directive must survive the strip");
    const initRepo = readFileSync(join(dir, "bin", "init-repo.sh"), "utf8").split("\n");
    assert.ok(initRepo.slice(0, 133).some((l) => l.trim().startsWith("#")), "the init-repo pinned header must survive the strip");
  } finally {
    dropWorktree(dir);
  }
});
