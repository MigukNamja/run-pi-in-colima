// Seam: template rendering (issue #61, ADR-0004 amendment 2026-10-18).
// The installer's generated payloads used to be heredocs inside
// bin/init-repo.sh; they are now template files in bin/lib/tpl/ rendered by
// render_template (bin/lib/render.sh). This file tests the RENDER MECHANICS
// in isolation; test/templategolden.test.mjs pins the rendered BYTES against
// frozen goldens (byte fidelity is load-bearing: the image-input hashes cover
// the rendered Dockerfile, so a drift forces pointless rebuilds).
//
// Spec, independent of the implementation:
//   - every __NAME__ placeholder is replaced with the value of the
//     NAME=VALUE pair, everywhere it occurs (tui.mts expands $MODEL shell
//     style — all occurrences);
//   - values may contain slashes, ampersands, globs and newlines (the
//     multi-line ADVISOR_BLOCK lands inside the Dockerfile verbatim);
//   - the output is byte-preserving: DST = SRC with substitutions, nothing
//     added or stripped — including the trailing newline;
//   - substitution is sequential (later pairs see earlier output);
//   - fail-loud: 1 missing template, 2 malformed NAME=VALUE pair, 3 a
//     __NAME__-shaped placeholder survived rendering (including one that a
//     call-site VALUE injected — call-site values must not be
//     placeholder-shaped);
//   - bash-3.2-safe: bash-native ${var//pat/repl}, no sed, no envsubst.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const RENDER = resolve(import.meta.dirname, "..", "bin", "lib", "render.sh");

// Run render_template against a scratch template; returns { status, stderr,
// out } where out is the DST path (written only on success).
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
