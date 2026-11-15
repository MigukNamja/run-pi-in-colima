/**
 * Seam: the no-comments policy gate, comment-gate/src/nocomments.mjs (issue #277,
 * ADR-0016). The hook (.githooks/pre-commit, behind the PI_CODING_AGENT
 * marker) and the CI backstop (.github/workflows/comment-gate.yml) both call
 * this module's check --staged; this suite family is its owner test and the
 * spec — this file carries the bash and awk differential fixtures, and the
 * nocomments-* siblings carry the rest (js, py, yaml, Dockerfile, scoping,
 * cli, fix, allowlist, hook e2e).
 *
 * Spec, independent of the implementation: every detection rule is pinned
 * DIFFERENTIALLY against the real interpreter — bash and awk decide what is
 * actually a comment (each fixture asserts the interpreter's verdict first
 * where cheap, then the tool's agreement), so a lexer change that disagrees
 * with the language is a test failure, not a silent policy drift.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { check, flaggedLines, scratch } from "./lib/gate-harness.mjs";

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
  { name: "dollar double-quote locale string, comment after it", code: 'echo $"localized text" # trailing\necho ok\n', comment: true },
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
