import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
const ROOT = resolve(import.meta.dirname, "..");
const INTERACTIVE = "bin/lib/slice/tpl/Dockerfile.tpl";
const AFK = "bin/lib/slice/tpl/Dockerfile.afk.tpl";
const START = /^ARG RW_VERSION=/;
const END = /^\s*case "\$RW_ACTUAL" in /;

const pin = () =>
  execFileSync("bash", ["-c", `. "${join(ROOT, "bin/lib/repowisepin.sh")}"; repowise_pin`], { encoding: "utf8" }).trim();

function block(rel, version) {
  const lines = readFileSync(join(ROOT, rel), "utf8").replaceAll("__RW_VERSION__", version).split("\n");
  const from = lines.findIndex((l) => START.test(l));
  const to = lines.findIndex((l, i) => i > from && END.test(l));
  assert.ok(from >= 0 && to > from, `${rel}: repowise install block not found`);
  return lines.slice(from, to + 1);
}

const find = (lines, re) => lines.filter((l) => re.test(l));

test("both images render RW_VERSION equal to repowise_pin", () => {
  const v = pin();
  for (const rel of [INTERACTIVE, AFK]) {
    assert.equal(block(rel, v)[0], `ARG RW_VERSION=${v}`, `${rel}: RW_VERSION differs from repowise_pin ${v}`);
  }
});

const FACETS = {
  "parser.h url": /tree-sitter\/v[0-9.]+\/lib\/src\/parser\.h/,
  "parser.h sha256": /sha256sum -c|printf '%s  %s\\n' [0-9a-f]{64}/,
  venv: /python3 -m venv/,
  "CPATH pip install": /CPATH=.*pip install/,
  symlink: /ln -s \/opt\/repowise/,
  "version assertion": /RW_ACTUAL/,
};

for (const [name, re] of Object.entries(FACETS)) {
  test(`repowise ${name} lines match across both templates`, () => {
    const v = pin();
    const a = find(block(INTERACTIVE, v), re);
    const b = find(block(AFK, v), re);
    assert.ok(a.length > 0, `${INTERACTIVE}: no ${name} line`);
    assert.deepEqual(a, b, `${name} differs between ${INTERACTIVE} and ${AFK}`);
  });
}

test("the whole repowise install block is identical in both templates", () => {
  const v = pin();
  const a = block(INTERACTIVE, v);
  const b = block(AFK, v);
  const i = a.findIndex((l, n) => l !== b[n]);
  assert.equal(i, -1, `line ${i + 1} of the block differs:\n  ${INTERACTIVE}: ${a[i]}\n  ${AFK}: ${b[i]}`);
  assert.equal(a.length, b.length, `block length differs between ${INTERACTIVE} and ${AFK}`);
});
