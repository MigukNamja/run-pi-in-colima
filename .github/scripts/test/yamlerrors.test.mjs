import { test } from "node:test";
import assert from "node:assert/strict";
import { yamlErrors } from "../yamlerrors.mjs";

test("a colon-space inside a plain scalar is an error naming its line", () => {
  const errs = yamlErrors("nodes:\n  - id: a\n    run: echo commit: V8\n");
  assert.equal(errs.length > 0, true);
  assert.match(errs[0], /^line 3: /);
});

test("tabs, duplicate keys and unbalanced double quotes are errors", () => {
  assert.ok(yamlErrors("a:\n\t- b\n").length > 0);
  assert.ok(yamlErrors("a: 1\na: 2\n").length > 0);
  assert.ok(yamlErrors('a: "open\nb: 1\n').length > 0);
});

test("a well-formed document has no errors", () => {
  assert.deepEqual(yamlErrors("name: x\nnodes:\n  - id: a\n    run: 'echo commit: V8'\n"), []);
});
