import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fold, classifyCondition, findAssertions, collectBindings, addedLines } from "../../../.github/scripts/paddinggate.mjs";
import { maskJs } from "../../../.github/scripts/assertionslib/mask.mjs";
import { classSteps, steps } from "./steplist.mjs";

const ROOT = join(import.meta.dirname, "..", "..", "..");
const GATE = join(ROOT, ".github", "scripts", "paddinggate.mjs");
const DOC = join(ROOT, "docs", "architecture", "gates.md");

const gate = (args, cwd) => {
  const r = spawnSync(process.execPath, [GATE, ...args], { cwd, encoding: "utf8" });
  return { status: r.status, out: `${r.stdout || ""}${r.stderr || ""}` };
};

function withGitRepo(fn) {
  const dir = mkdtempSync(join(tmpdir(), "padding-"));
  try {
    const sh = (words) => spawnSync("git", words, { cwd: dir, encoding: "utf8" });
    sh(["init", "-q"]);
    sh(["config", "user.email", "t@example.com"]);
    sh(["config", "user.name", "t"]);
    fn(dir, sh);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function commit(dir, sh, name, text) {
  writeFileSync(join(dir, name), text);
  sh(["add", "-A"]);
  sh(["commit", "-qm", "c"]);
  return sh(["rev-parse", "HEAD"]).stdout.trim();
}

const verdicts = [
  ["true", "static"], ["false", "ok"], ["1 === 1", "static"], ["2 + 2 === 4", "static"],
  ["!false", "static"], ['"a" === "a"', "static"], ["x === x", "static"],
  ['typeof a === typeof a', "static"], ["arr.length >= 0", "static"], ["arr.length > -1", "static"],
  ["arr.length > 0", "ok"], ["x !== undefined", "vacuous"], ["x !== null", "vacuous"],
  ["x != null", "vacuous"], ['typeof x === "undefined"', "vacuous"], ["!!x", "vacuous"],
  ["Boolean(x)", "vacuous"], ["x", "vacuous"], ["Number.isFinite(x)", "ok"], ["x > 0", "ok"],
  ["x === y", "ok"], ['typeof x === "string"', "ok"], ["Number.isNaN(n)", "ok"],
  ["x !== undefined && y > 0", "ok"], ["!Number.isFinite(x)", "ok"],
];

test("the fold proves constants and leaves anything input-dependent opaque", () => {
  const b = { n: { k: "lit", v: 5 } };
  assert.equal(fold("true", {}).k, "lit");
  assert.equal(fold("2 + 2 === 4", {}).v, true);
  assert.equal(fold("n === 5", b).v, true);
  assert.equal(fold("n === 6", b).v, false);
  assert.equal(fold("Number.isFinite(x)", {}).k, "opaque");
  assert.equal(fold("x > 0", {}).k, "opaque");
  assert.equal(fold("x === x", {}).k, "opaque");
  assert.equal(fold("arr.length >= 0", { arr: { k: "lit", v: [] } }).k, "opaque");
});

test("each condition is classified by what it can prove, not by how it is spelled", () => {
  for (const [src, want] of verdicts) assert.equal(classifyCondition(src, {}), want, src);
});

test("every accepted assertion form is found and near-miss names are not", () => {
  const src = [
    "function a(x) {",
    "  console.assert(true, 'm');",
    "  assert(x > 0, 'm');",
    "  assert.ok(Number.isFinite(x), 'm');",
    "  t.assert(x !== null, 'm');",
    "  myAssert(x);",
    "  obj.assert(x);",
    "  return x;",
    "}",
  ].join("\n");
  const found = findAssertions(src);
  assert.equal(found.length, 4);
  assert.deepEqual(found.map((f) => f.line), [2, 3, 4, 5]);
});

test("a masked string cannot forge an assertion the scanner sees", () => {
  const src = ['export const s = "console.assert(true, \'m\')";', "export function f(x) {", "  return x;", "}", ""].join("\n");
  assert.equal(findAssertions(maskJs(src)).length, 0);
  assert.equal(findAssertions(src).length, 1, "unmasked, the string does look like a call");
});

test("bindings come from const literals and never from a parameter of the same name", () => {
  const b = collectBindings('const total = 5;\nfunction f(n) { return n; }\nexport const s = "a";\n');
  assert.equal(b.total.v, 5);
  assert.equal(b.s.v, "a");
  assert.equal(Object.hasOwn(b, "n"), false, "a parameter shadows a same-named const");
  assert.equal(classifyCondition("total === 5", b), "static");
});

test("a value the code reassigns is no binding, so a real check stands", () => {
  const b = collectBindings('let i = 0;\nconst MAX_HEAD = 10;\nlet gone = true;\n');
  assert.equal(b.MAX_HEAD.v, 10);
  assert.equal(Object.hasOwn(b, "i"), false, "let is reassigned, so its literal proves nothing");
  assert.equal(Object.hasOwn(b, "gone"), false);
  assert.equal(classifyCondition("i <= MAX_HEAD", b), "ok");
  assert.equal(classifyCondition('typeof gone === "boolean"', b), "ok");
});

test("only the lines the diff adds are judged", () => {
  const diff = ["--- a/x.mjs", "+++ b/x.mjs", "@@ -0,0 +1,3 @@", "+console.assert(true, 'm');", "+console.assert(1, 'm');", "+export const k = 2;"].join("\n");
  assert.deepEqual([...addedLines(diff).get("x.mjs")], [1, 2, 3]);
});

test("an added line whose own text starts with ++ is still an added line", () => {
  const diff = ["--- a/x.mjs", "+++ b/x.mjs", "@@ -1 +1,4 @@", "+++ a string", "++ plus", "+console.assert(x > 0, 'm');", "+more"].join("\n");
  assert.deepEqual([...addedLines(diff).get("x.mjs")], [1, 2, 3, 4], "a header is matched by its exact shape, never by a prefix that hunk content can also wear");
});

test("a deletion beside an edit adds nothing to the file before it", () => {
  withGitRepo((dir, sh) => {
    writeFileSync(join(dir, "keep.mjs"), "a1\n");
    writeFileSync(join(dir, "zzz.mjs"), "d1\n");
    sh(["add", "-A"]);
    sh(["commit", "-qm", "seed"]);
    writeFileSync(join(dir, "keep.mjs"), "a1\na2\n");
    sh(["rm", "-q", "zzz.mjs"]);
    sh(["add", "-A"]);
    sh(["commit", "-qm", "edit"]);
    const added = addedLines(sh(["diff", "-U0", "HEAD~1..HEAD"]).stdout);
    assert.deepEqual([...added.get("keep.mjs")], [2], "the deleted file's +++ header must not land on the edited file's last line number");
    assert.equal(added.has("zzz.mjs"), false, "a deleted file holds no head blob, so it carries no added lines at all");
  });
});

test("a deletion after a file emptied to zero lines does not abort the scan", () => {
  withGitRepo((dir, sh) => {
    writeFileSync(join(dir, "aaa.mjs"), Array.from({ length: 63 }, (_, i) => `l${i + 1}`).join("\n") + "\n");
    writeFileSync(join(dir, "zzz.mjs"), "d1\n");
    sh(["add", "-A"]);
    sh(["commit", "-qm", "seed"]);
    writeFileSync(join(dir, "aaa.mjs"), "");
    sh(["rm", "-q", "zzz.mjs"]);
    sh(["add", "-A"]);
    sh(["commit", "-qm", "edit"]);
    const added = addedLines(sh(["diff", "-U0", "HEAD~1..HEAD"]).stdout);
    assert.deepEqual([...added], [["aaa.mjs", new Set()]], "the emptied file adds nothing and the deletion beside it adds nothing");
  });
});

test("a condition that cannot be false refuses the run", () => {
  withGitRepo((dir, sh) => {
    const base = commit(dir, sh, "seed.mjs", "export const seed = 1;\n");
    commit(dir, sh, "pad.mjs", 'export function f(x) {\n  console.assert(Number.isFinite(x), "finite");\n  console.assert(true, "always");\n  return x;\n}\n');
    const r = gate(["--base", base], dir);
    assert.equal(r.status, 1);
    assert.match(r.out, /true whatever the code under test does/);
  });
});

test("a value the file bound to a literal is padding, not a check", () => {
  withGitRepo((dir, sh) => {
    const base = commit(dir, sh, "seed.mjs", "export const seed = 1;\n");
    commit(dir, sh, "prov.mjs", 'export const n = 5;\nexport function f() {\n  console.assert(n === 5, "n");\n  console.assert(Number.isFinite(n), "finite");\n  return n;\n}\n');
    assert.equal(gate(["--base", base], dir).status, 1);
  });
});

test("a diff of only genuine assertions is clean", () => {
  withGitRepo((dir, sh) => {
    const base = commit(dir, sh, "seed.mjs", "export const seed = 1;\n");
    commit(dir, sh, "real.mjs", 'export function f(x) {\n  console.assert(Number.isFinite(x), "finite");\n  console.assert(x > 0, "positive");\n  return x;\n}\n');
    const r = gate(["--base", base], dir);
    assert.equal(r.status, 0, r.out);
  });
});

test("a diff that is mostly vacuous guards refuses on the share, not on one line", () => {
  withGitRepo((dir, sh) => {
    const base = commit(dir, sh, "seed.mjs", "export const seed = 1;\n");
    commit(
      dir,
      sh,
      "vac.mjs",
      'export function f(x) {\n  console.assert(x !== undefined, "a");\n  console.assert(x !== null, "b");\n'
        + '  console.assert(typeof x !== "undefined", "c");\n  console.assert(Boolean(x), "d");\n'
        + '  console.assert(Number.isFinite(x), "e");\n  return x;\n}\n',
    );
    const r = gate(["--base", base], dir);
    assert.equal(r.status, 1);
    assert.match(r.out, /vacuous/);
  });
});

test("the verdict is the commit's blob, whatever the working copy says", () => {
  const padded = 'export function f(x) {\n  assert(x !== undefined, "a");\n  assert(x !== null, "b");\n  assert(typeof x !== "undefined", "c");\n  return x;\n}\n';
  const real = 'export function f(x) {\n  assert(Number.isFinite(x), "finite");\n  assert(x > 0, "positive");\n  assert(typeof x === "string", "string");\n  return x;\n}\n';
  withGitRepo((dir, sh) => {
    const base = commit(dir, sh, "seed.mjs", "export const seed = 1;\n");
    commit(dir, sh, "pad.mjs", padded);
    writeFileSync(join(dir, "pad.mjs"), real);
    const r = gate(["--base", base], dir);
    assert.equal(r.status, 1, `the padding the commit carries must be refused however the tree reads: ${r.out}`);
    assert.match(r.out, /3 of 3 added assertions are vacuous/, "the refusal names the commit's own vacuous share, not a scan that ran and found nothing");
  });
  withGitRepo((dir, sh) => {
    const base = commit(dir, sh, "seed.mjs", "export const seed = 1;\n");
    commit(dir, sh, "real.mjs", real);
    writeFileSync(join(dir, "real.mjs"), padded);
    const r = gate(["--base", base], dir);
    assert.equal(r.status, 0, `an uncommitted drift toward padding is not this commit's sin: ${r.out}`);
    assert.match(r.out, /judged 3 added assertions, 0 vacuous, none refused/, "the pass is the commit's own three real checks, not a scan that judged nothing");
  });
});

test("#2127: a base that moved past the fork point is judged over the branch's own change, not over main's", () => {
  const padded = [
    "export function f(x) {",
    '  console.assert(Number.isFinite(x), "finite");',
    '  console.assert(true, "always");',
    '  console.assert(x !== undefined, "a");',
    '  console.assert(x !== null, "b");',
    "  return x;",
    "}",
    "",
  ].join("\n");
  const trimmed = 'export function f(x) {\n  console.assert(Number.isFinite(x), "finite");\n  return x;\n}\n';
  const clean = 'export function g(x) {\n  console.assert(Number.isFinite(x), "finite");\n  console.assert(x > 0, "positive");\n  return x;\n}\n';
  withGitRepo((dir, sh) => {
    const baseBranch = sh(["branch", "--show-current"]).stdout.trim();
    commit(dir, sh, "pad.mjs", padded);
    sh(["checkout", "-q", "-b", "work"]);
    commit(dir, sh, "work.mjs", clean);
    sh(["checkout", "-q", baseBranch]);
    commit(dir, sh, "pad.mjs", trimmed);
    sh(["checkout", "-q", "work"]);
    const r = gate(["--base", baseBranch, "--head", "HEAD"], dir);
    assert.equal(r.status, 0, `the padding main already dropped is not this branch's: ${r.out}`);
    assert.match(r.out, /judged 2 added assertions, 0 vacuous, none refused/, `only the branch's own two assertions were judged: ${r.out}`);
  });
});

test("usage and a bad base refuse loudly rather than passing", () => {
  assert.equal(gate([], ROOT).status, 2);
  assert.equal(gate(["--base", "no-such-ref-at-all"], ROOT).status, 2);
});

test("the gate is wired as a push step and carries its own gates.md row", () => {
  assert.ok(steps().includes("padding"), "the mirror does not run the padding step");
  assert.ok(classSteps("push").includes("padding"), "pre-push does not run the padding step");
  assert.match(readFileSync(DOC, "utf8"), /^\| `padding` \|/m);
});

const PADDED_BLOB = 'export function f(x) {\n  console.assert(x !== undefined, "a");\n  console.assert(x !== null, "b");\n  console.assert(typeof x !== "undefined", "c");\n  return x;\n}\n';

test("#2146: a path git C-quotes is judged like its ASCII twin, not skipped", () => {
  for (const name of ["pad.mjs", "caf\u00e9.mjs", 'pad"x.mjs']) {
    withGitRepo((dir, sh) => {
      const base = commit(dir, sh, "seed.mjs", "export const seed = 1;\n");
      commit(dir, sh, name, PADDED_BLOB);
      const r = gate(["--base", base], dir);
      assert.equal(r.status, 1, `${name}: ${r.out}`);
      assert.match(r.out, /3 of 3 added assertions are vacuous/, name);
    });
  }
});

test("#2146: a name git pads with a trailing TAB is judged like its unpadded twin", () => {
  for (const name of ["sp ace.mjs", "trail .mjs"]) {
    withGitRepo((dir, sh) => {
      const base = commit(dir, sh, "seed.mjs", "export const seed = 1;\n");
      commit(dir, sh, name, PADDED_BLOB);
      const r = gate(["--base", base], dir);
      assert.equal(r.status, 1, `${name}: ${r.out}`);
      assert.match(r.out, /3 of 3 added assertions are vacuous/, name);
    });
  }
});

test("#2146: a file block whose header names no b/ path refuses instead of reporting a clean verdict", () => {
  const diff = ["diff --git x.mjs x.mjs", "--- x.mjs", "+++ x.mjs", "@@ -0,0 +1 @@", "+console.assert(true, 'm');"].join("\n");
  assert.throws(() => addedLines(diff), /no readable "\+\+\+ b\/<path>" header/);
});

test("#2146: a changed file the masker cannot read refuses, naming the file", () => {
  withGitRepo((dir, sh) => {
    const base = commit(dir, sh, "seed.mjs", "export const seed = 1;\n");
    commit(dir, sh, "broken.mjs", 'export function f(x) {\n  console.assert(x !== undefined, "a");\n}\nconst oops = `unterminated\n');
    const r = gate(["--base", base], dir);
    assert.equal(r.status, 2, r.out);
    assert.match(r.out, /broken\.mjs could not be masked/);
  });
});