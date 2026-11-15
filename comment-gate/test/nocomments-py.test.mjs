/**
 * Seam: the no-comments policy gate's python fixtures — python3 decides
 * what parses and what is a comment (part of the
 * comment-gate/src/nocomments.mjs spec family).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { check, flaggedLines, scratch, TOOL, ROOT } from "./lib/gate-harness.mjs";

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
