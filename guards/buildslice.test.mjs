import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const BUILD = /^bin\/lib\/image\/(imagebuild|interactivebuild|pimirror|dockerignore)(lib\/[\w.-]+)?(\.sh)?$/;
const SLICE = /^bin\/lib\/slice\/(afkslice|interactiveslice|shipmanifest|render|pipatchrender|tuirender)(lib\/[\w.-]+)?(\.sh)?$/;
const DEF = /^\s*(?:function\s+)?([A-Za-z_]\w*)\s*\(\)\s*\{/gm;
const LOAD = /\bsource\b|^\s*\.\s/;

const code = (text) => text.replace(/^\s*#.*$/gm, "");
const tail = (path) => path.replace(/^bin\/lib\/(slice\/)?/, "");
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const defsOf = (text) => [...code(text).matchAll(DEF)].map((m) => m[1]);

function sliceNames(files, buildDefs) {
  const defs = new Set();
  for (const [path, text] of Object.entries(files)) {
    if (SLICE.test(path)) for (const name of defsOf(text)) defs.add(name);
  }
  return [...defs].filter((name) => !buildDefs.has(name));
}

function sourceFindings(path, text, targets) {
  const out = [];
  for (const line of code(text).split("\n")) {
    const hit = targets.find((t) => new RegExp(`(?<![\\w])${escape(t)}`).test(line));
    if (hit && LOAD.test(line)) out.push(`${path} sources ${hit}`);
  }
  return out;
}

function callFindings(path, text, names) {
  const body = code(text);
  return names
    .filter((name) => new RegExp(`(?<![\\w-])${name}(?![\\w-])`).test(body))
    .map((name) => `${path} calls ${name}`);
}

export function violations(files) {
  const paths = Object.keys(files);
  const buildPaths = paths.filter((p) => BUILD.test(p));
  const buildDefs = new Set(buildPaths.flatMap((p) => defsOf(files[p])));
  const targets = paths.filter((p) => SLICE.test(p)).map(tail);
  const names = sliceNames(files, buildDefs);
  return buildPaths.flatMap((p) => [
    ...sourceFindings(p, files[p], targets),
    ...callFindings(p, files[p], names),
  ]);
}

function trackedLibFiles() {
  const r = spawnSync("git", ["ls-files", "bin/lib"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const paths = r.stdout.split("\n").filter((p) => /^bin\/lib\/[\w.-]+(\/[\w.-]+){0,2}\.sh$/.test(p));
  return Object.fromEntries(paths.map((p) => [p, readFileSync(resolve(ROOT, p), "utf8")]));
}

const fixture = (extra = {}) => ({
  "bin/lib/slice/render.sh": "render_template() {\n  :\n}\n",
  "bin/lib/slice/shipmanifest.sh": "shipmanifest_ship() {\n  :\n}\n",
  "bin/lib/slice/afkslicelib/wiring.sh": "afkslice_wire() {\n  :\n}\n",
  "bin/lib/image/imagebuild.sh": "image_ensure() {\n  :\n}\n",
  "bin/lib/image/pimirror.sh": 'PIMIRROR_TPL="bin/lib/slice/tpl/Dockerfile.tpl"\npimirror_x() {\n  :\n}\n',
  ...extra,
});

test("#993 the fixture tree is clean, and tpl data reads are allowed", () => {
  assert.deepEqual(violations(fixture()), []);
});

test("#993 a build unit sourcing a slice file is refused", () => {
  const bad = fixture({ "bin/lib/image/imagebuild.sh": 'source "$DIR/render.sh"\n' });
  assert.deepEqual(violations(bad), ["bin/lib/image/imagebuild.sh sources render.sh"]);
});

test("#993 a build unit sourcing a slice file through bash -c is refused", () => {
  const bad = fixture({ "bin/lib/image/pimirror.sh": `v="$(bash -c 'source "$1/lib/shipmanifest.sh"' _)"\n` });
  assert.deepEqual(violations(bad), ["bin/lib/image/pimirror.sh sources shipmanifest.sh"]);
});

test("#993 a build unit calling a slice function is refused", () => {
  const bad = fixture({ "bin/lib/image/imagebuild.sh": "image_ensure() {\n  render_template x\n}\n" });
  assert.deepEqual(violations(bad), ["bin/lib/image/imagebuild.sh calls render_template"]);
});

test("#993 a commented mention and a slice-side use of build code are not findings", () => {
  const ok = fixture({
    "bin/lib/image/imagebuild.sh": "# render.sh is sourced elsewhere\nimage_ensure() {\n  :\n}\n",
    "bin/lib/slice/afkslicelib/wiring.sh": 'source "$DIR/imagebuild.sh"\nafkslice_wire() {\n  image_ensure\n}\n',
  });
  assert.deepEqual(violations(ok), []);
});

test("#993 the real tree: build units never source or call slice-shipping units", () => {
  assert.deepEqual(violations(trackedLibFiles()), []);
});
