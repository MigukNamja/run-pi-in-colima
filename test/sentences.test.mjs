// #194 — direct unit tests for bin/lib/sentences.sh: the module's OWN
// contract, beyond the #170 template-side lockstep (test/refusaltable.test.mjs
// owns table↔template discipline — census, no hand-copies, array↔assignment
// NAME lockstep — but never asserted the module's own invariants):
//
//   1. sourcing is inert — the module defines variables and one array, and
//      nothing else: no stdout, no files, exit 0. launchers.sh and the test
//      render snippets source it mid-render; any surprise output would leak
//      into rendered launcher bytes;
//   2. no value contains a single quote (the module header's documented
//      invariant): the render expands SENTENCE_ARGS into render_template's
//      argv as NAME=$VALUE — a single quote in a value breaks that expansion
//      (and a future wording change could silently reintroduce one);
//   3. the two template-text values keep the literal $DF — single-quoted in
//      the module so runtime interpolation happens in the rendered launcher's
//      own double quotes, exactly as the #170 byte-exact move promised. A
//      regression to double quotes would bake the installer's (or the test's)
//      path into the launcher instead of the launcher's $DF variable;
//   4. SENTENCE_ARGS reconstructs the assignments BYTE-EXACTLY: #170's
//      lockstep compares NAME SETS; this pins VALUES — an array entry with a
//      mangled or drifted value reds here, not only at the next re-bless.
//
// Values are read by sourcing the module in a bash subshell (bash 3.2-safe —
// no ${!prefix@}); entries are dumped with \x1f separators because the values
// are prose that may contain any other character.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const R = (p) => resolve(import.meta.dirname, "..", p);
const TABLE = R("bin/lib/sentences.sh");

function sentVars() {
  const script = [
    "set -eu",
    'source "$1"',
    'for n in $(grep -oE "^SENT_[A-Z_]+=" "$1" | sed "s/=$//"); do',
    '  eval "v=\\$$n"',
    '  printf "%s\\x1f%s\\n" "$n" "$v"',
    "done",
  ].join("\n");
  const r = spawnSync("bash", ["-c", script, "sentences", TABLE], { encoding: "utf8" });
  assert.equal(r.status, 0, `bin/lib/sentences.sh must source cleanly: ${r.stderr}`);
  const vars = {};
  for (const line of r.stdout.split("\n").filter(Boolean)) {
    const [name, ...rest] = line.split("\x1f");
    vars[name] = rest.join("\x1f");
  }
  return vars;
}

function sentArgs() {
  const script = [
    "set -eu",
    'source "$1"',
    'for kv in "${SENTENCE_ARGS[@]}"; do printf "%s\\n" "$kv"; done',
  ].join("\n");
  const r = spawnSync("bash", ["-c", script, "sentences", TABLE], { encoding: "utf8" });
  assert.equal(r.status, 0, `SENTENCE_ARGS must be defined: ${r.stderr}`);
  return r.stdout.split("\n").filter(Boolean);
}

test("#194 sourcing the table is inert: no stdout, no files, exit 0", () => {
  const cwd = mkdtempSync(join(tmpdir(), "sentences-"));
  try {
    const r = spawnSync("bash", ["-c", 'source "$1"', "sentences", TABLE], {
      encoding: "utf8",
      cwd,
    });
    assert.equal(r.status, 0, `sourcing must succeed: ${r.stderr}`);
    assert.equal(r.stdout, "", `definitions only — no output may leak into renderers; got: ${JSON.stringify(r.stdout)}`);
    assert.deepEqual(readdirSync(cwd), [], "sourcing must create no files");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("#194 no value contains a single quote (the render-args invariant)", () => {
  const vars = sentVars();
  assert.ok(Object.keys(vars).length >= 8, "the module's SENT_* assignments must be enumerable");
  for (const [name, value] of Object.entries(vars)) {
    assert.ok(!value.includes("'"), `${name} contains a single quote — the NAME=$VALUE render expansion would break`);
    assert.ok(!value.includes("\n"), `${name} contains a newline — args are one-per-line`);
  }
});

test("#194 the template-text values keep the literal $DF (no render-time interpolation)", () => {
  const vars = sentVars();
  for (const name of ["SENT_STALE_TEMPLATE", "SENT_PIMIRROR_REFRESH"]) {
    assert.ok(vars[name].includes("$DF"), `${name} must carry the literal $DF (single-quoted template text)`);
  }
});

test("#194 SENTENCE_ARGS reconstructs the assignments byte-exactly, in order, no duplicates", () => {
  const vars = sentVars();
  const args = sentArgs();
  const names = args.map((kv) => kv.slice(0, kv.indexOf("=")));
  assert.equal(new Set(names).size, names.length, "no duplicate entries");
  assert.equal(args.length, Object.keys(vars).length, "one arg per assignment");
  for (const kv of args) {
    const name = kv.slice(0, kv.indexOf("="));
    const value = kv.slice(kv.indexOf("=") + 1);
    assert.ok(name.startsWith("SENT_"), `entry name must be a SENT_* variable: ${name}`);
    assert.equal(value, vars[name], `${name}: the array entry must equal the module's assignment byte-for-byte`);
  }
});
