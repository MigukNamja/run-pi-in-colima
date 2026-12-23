import { test } from "node:test";
import assert from "node:assert/strict";
import { gate, withGitRepo, commitFile } from "./padding-helpers.mjs";

const withAssert = (cond) => `export function f(x) {\n  console.assert(${cond}, "x");\n  return x;\n}\n`;

test("#2270: a short-circuit that is always true refuses like the literal it hides", () => {
  for (const cond of ["0 || true", "true"]) {
    withGitRepo((dir, sh) => {
      const base = commitFile(dir, sh, "seed.mjs", "export const seed = 1;\n");
      commitFile(dir, sh, "pad.mjs", withAssert(cond));
      const r = gate(["--base", base], dir);
      assert.equal(r.status, 1, `${cond} is true whatever the code under test does, so it must refuse: ${r.out}`);
      assert.match(r.out, /true whatever the code under test does/, cond);
    });
  }
});

test("#2270: && returns an operand by the left's truthiness, not by boolean equality", () => {
  withGitRepo((dir, sh) => {
    const base = commitFile(dir, sh, "seed.mjs", "export const seed = 1;\n");
    commitFile(dir, sh, "pad.mjs", withAssert("1 && true"));
    const r = gate(["--base", base], dir);
    assert.equal(r.status, 1, `a truthy left hands the verdict to the always-true right: ${r.out}`);
    assert.match(r.out, /true whatever the code under test does/);
  });
  withGitRepo((dir, sh) => {
    const base = commitFile(dir, sh, "seed.mjs", "export const seed = 1;\n");
    commitFile(dir, sh, "real.mjs", withAssert("1 && Number.isFinite(x)"));
    const r = gate(["--base", base], dir);
    assert.equal(r.status, 0, `a truthy left returns the real check on the right, never a verdict of its own: ${r.out}`);
    assert.match(r.out, /judged 1 added assertion, 0 vacuous, none refused/);
  });
  withGitRepo((dir, sh) => {
    const base = commitFile(dir, sh, "seed.mjs", "export const seed = 1;\n");
    commitFile(dir, sh, "falsy.mjs", withAssert("0 && true"));
    const r = gate(["--base", base], dir);
    assert.equal(r.status, 0, `a falsy left returns itself, so the condition is never true: ${r.out}`);
    assert.match(r.out, /judged 1 added assertion, 0 vacuous, none refused/);
  });
});