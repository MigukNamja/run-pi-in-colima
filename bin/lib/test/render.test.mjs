import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const RENDER = resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "slice", "render.sh");

function run(tplContent, args) {
  const dir = mkdtempSync(join(tmpdir(), "render-"));
  const tpl = join(dir, "t.tpl");
  const out = join(dir, "out");
  writeFileSync(tpl, tplContent);
  const r = spawnSync(
    "bash",
    ["-c", `source ${JSON.stringify(RENDER)} && render_template ${JSON.stringify(out)} ${JSON.stringify(tpl)} "$@"`, "render_template", ...args],
    { encoding: "utf8" },
  );
  return { ...r, out };
}

const readOut = (r) => readFileSync(r.out, "utf8");

test("replaces every occurrence of a placeholder", () => {
  const r = run("const A = __X__;\nuse(__X__, __X__);\n", ["X=1"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readOut(r), "const A = 1;\nuse(1, 1);\n");
});

test("values with slashes, ampersands and globs land verbatim", () => {
  const r = run("path: __P__\n", ["P=a/b&c*.txt"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readOut(r), "path: a/b&c*.txt\n");
});

test("multi-line value renders verbatim (ADVISOR_BLOCK shape)", () => {
  const block = "# >>> marker >>>\nCOPY --chown=${U}:${G} f.json /home/agent/f.json\n# <<< marker <<<";
  const r = run("before __BLOCK__ after\n", ["BLOCK=" + block]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readOut(r), `before ${block} after\n`);
});

test("output is byte-preserving: trailing newline kept, none added", () => {
  const withNl = run("no placeholders here\n", []);
  assert.equal(withNl.status, 0, withNl.stderr);
  assert.equal(readOut(withNl), "no placeholders here\n");
  const noNl = run("no trailing newline", []);
  assert.equal(noNl.status, 0, noNl.stderr);
  assert.equal(readOut(noNl), "no trailing newline");
});

test("substitution is sequential: later pairs see earlier output", () => {
  const r = run("__A__\n", ["A=__B__-tail", "B=resolved"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readOut(r), "resolved-tail\n");
});

test("fail-loud: missing template exits 1", () => {
  const dir = mkdtempSync(join(tmpdir(), "render-"));
  const r = spawnSync(
    "bash",
    ["-c", `source ${JSON.stringify(RENDER)} && render_template ${JSON.stringify(join(dir, "out"))} ${JSON.stringify(join(dir, "nope.tpl"))}`],
    { encoding: "utf8" },
  );
  assert.equal(r.status, 1);
  assert.match(r.stderr, /template not found/);
});

test("fail-loud: malformed NAME=VALUE pair exits 2", () => {
  const r = run("x\n", ["NOT_A_PAIR"]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /NAME=VALUE/);
});

test("fail-loud: non-identifier placeholder name exits 2", () => {
  const r = run("x\n", ["9BAD=1"]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /identifier/);
});

test("fail-loud: surviving placeholder exits 3 and names it", () => {
  const r = run("leftover __UNTOUCHED__ here\n", ["OTHER=1"]);
  assert.equal(r.status, 3);
  assert.match(r.stderr, /__UNTOUCHED__/);
});

test("fail-loud: a placeholder-shaped VALUE cannot smuggle through", () => {
  const r = run("value: __V__\n", ["V=__SNEAKY__"]);
  assert.equal(r.status, 3);
  assert.match(r.stderr, /__SNEAKY__/);
});
