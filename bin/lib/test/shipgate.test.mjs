import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const SHIPGATE = resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "slice", "afkslicelib", "shipgate.sh");
const SHIPMANIFEST = resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "slice", "shipmanifest.sh");

function shippedNames() {
  const r = spawnSync("bash", ["-c", 'source "$1"; shipmanifest_afk_entries', "x", SHIPMANIFEST], { encoding: "utf8" });
  const names = r.stdout.split("\n").filter(Boolean);
  assert.ok(names.length > 0, "the manifest must list shipped modules, or the contract is vacuous");
  return names;
}

function contractArgs() {
  return [...shippedNames().map((n) => `.sandcastle/${n}`), ".sandcastle/prompt.md"];
}

function missing(expected, actual) {
  return expected.filter((e) => !actual.includes(e));
}

test("the AFK gate call site derives its list and keeps the generated paths first", () => {
  const phase = readFileSync(SHIPGATE, "utf8");
  const call = phase.split("\n").find((l) => l.includes("secret_literal_gate "));
  assert.match(call, /secret_literal_gate "\$AFK_DF" "\$AFK_MAIN" "\$\{gate_paths\[@\]\}"/);
  assert.ok(!/\.sandcastle\/[\w-]+\.\w+/.test(call), "no .sandcastle file literal may sit in the call");
});

test("the AFK gate receives every shipped module then prompt.md, once each, in manifest order", () => {
  const dir = mkdtempSync(join(tmpdir(), "shipgate-argv-"));
  try {
    const log = join(dir, "argv");
    const script = [
      "set -euo pipefail",
      'die() { printf "DIE: %s\\n" "$*" >&2; exit 9; }',
      `secret_literal_gate() { printf '%s\\n' "$@" > ${JSON.stringify(log)}; }`,
      `source ${JSON.stringify(SHIPMANIFEST)}`,
      `source ${JSON.stringify(SHIPGATE)}`,
      "afkslice_verify_main_pins() { :; }; afkslice_ship_modules() { :; }; afkslice_verify_main_imports() { :; }; shipmanifest_ship() { :; }",
      "AFK_DF=GEN_DF AFK_MAIN=GEN_MAIN SCRIPT_DIR=/nowhere",
      `cd ${JSON.stringify(dir)}`,
      "afkslice_ship_and_gate",
    ].join("\n");
    const r = spawnSync("bash", ["-c", script], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    const argv = readFileSync(log, "utf8").split("\n").filter(Boolean);
    assert.deepEqual(argv.slice(0, 2), ["GEN_DF", "GEN_MAIN"]);
    const rest = argv.slice(2);
    assert.deepEqual(missing(contractArgs(), rest), [], "shipped modules missing from the scan");
    assert.deepEqual(rest, contractArgs());
    assert.equal(new Set(rest).size, rest.length, "no duplicate path");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the AFK gate path helper dies when the manifest answers empty", () => {
  const script = [
    "set -uo pipefail",
    'die() { printf "DIE: %s\\n" "$*" >&2; exit 9; }',
    `source ${JSON.stringify(SHIPMANIFEST)}`,
    `source ${JSON.stringify(SHIPGATE)}`,
    "AFK_MODULES_SHIPPED=()",
    "afkslice_gate_paths",
  ].join("\n");
  const r = spawnSync("bash", ["-c", script], { encoding: "utf8" });
  assert.equal(r.status, 9);
  assert.match(r.stderr, /answered empty/);
});
