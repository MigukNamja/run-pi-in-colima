// #194 — push.config.sh under test. The file is the push skill's gate
// configuration (the consumer lives outside this tree — the skill reads it
// from the repo root), which is exactly why it needs pinning: nothing in the
// suite referenced it, so drift here would silently weaken the push gate
// (a dropped blocklist entry, a gates line that stops being a syntax check).
//
// The file's own contract, tested:
//   1. "assignments only, no side effects" (its header): sourcing defines
//      exactly the six PUSH_* variables and NOTHING else — no functions, no
//      output, no modified pre-existing variables, no files created;
//   2. PUSH_BLOCKLIST keeps the key files (.env, .sandcastle/.env) — the
//      fail-closed default that keeps the single key source out of pushes;
//   3. PUSH_GATES lines are `bash -n <existing file>` — SYNTAX checks on
//      files that exist: never executions, and never a reference to a file
//      a rename has orphaned;
//   4. PUSH_SUITES compiles as an extended regex (the skill applies it as
//      one to test paths) and keeps npm test in it;
//   5. the scalars are the documented defaults (branch main, remote origin).

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const CONFIG = resolve(ROOT, "push.config.sh");
const VARS = ["PUSH_BRANCH", "PUSH_REMOTE", "PUSH_GATES", "PUSH_SUITES", "PUSH_SKIP_PATTERNS", "PUSH_BLOCKLIST"];

// Census script: variable/function NAME sets before and after the source
// (compgen -v/-F — names only, never values: `declare -p` would print
// exported environment values into the subprocess's output). The diff is
// what the source ADDED; the comparison variable itself (b) is the only
// expected non-PUSH_ addition.
const CENSUS = [
  "b=$(compgen -v; compgen -F)",
  'source "$1"',
  "a=$(compgen -v; compgen -F)",
  "comm -13 <(printf '%s\\n' \"$b\" | sort -u) <(printf '%s\\n' \"$a\" | sort -u)",
].join("\n");

test("#194 sourcing defines exactly the six PUSH_* variables — nothing else changes", () => {
  const cwd = mkdtempSync(join(tmpdir(), "pushconfig-"));
  try {
    const s = spawnSync("bash", ["-c", CENSUS, "pushconfig", CONFIG], { encoding: "utf8", cwd });
    assert.equal(s.status, 0, `must source cleanly: ${s.stderr}`);
    const names = s.stdout.split("\n").filter(Boolean).sort();
    assert.deepEqual(
      names.filter((n) => n.startsWith("PUSH_")).sort(),
      [...VARS].sort(),
      "exactly the six PUSH_* variables may be added",
    );
    // b is the comparison variable itself; PIPESTATUS is set in the parent by
    // the snapshot command substitutions — bash bookkeeping, not the file's.
    assert.deepEqual(
      names.filter((n) => !n.startsWith("PUSH_") && n !== "b" && n !== "PIPESTATUS"),
      [],
      `no other variables or functions may be added (functions would be listed too); got: ${names}`,
    );
    assert.deepEqual(readdirSync(cwd), [], "sourcing must create no files");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("#194 the blocklist keeps the key files; gates are bash -n on existing files; suites compile", () => {
  // values are base64'd: PUSH_GATES/PUSH_BLOCKLIST are multiline, and any
  // in-band separator would corrupt the record structure.
  const dump = [
    "set -eu",
    'source "$1"',
    'for v in PUSH_BRANCH PUSH_REMOTE PUSH_GATES PUSH_SUITES PUSH_SKIP_PATTERNS PUSH_BLOCKLIST; do',
    '  eval "val=\\$$v"',
    '  printf \'%s %s\\n\' "$v" "$(printf %s "$val" | base64 | tr -d \'\\n\')"',
    "done",
  ].join("\n");
  const r = spawnSync("bash", ["-c", dump, "pushconfig", CONFIG], { encoding: "utf8", cwd: ROOT });
  assert.equal(r.status, 0, `must source and dump cleanly: ${r.stderr}`);
  const vars = {};
  for (const line of r.stdout.split("\n").filter(Boolean)) {
    const [name, b64] = line.split(" ");
    vars[name] = Buffer.from(b64, "base64").toString("utf8");
  }
  for (const v of VARS) assert.ok(vars[v] !== undefined && vars[v] !== "", `${v} must be set and non-empty`);

  assert.equal(vars.PUSH_BRANCH, "main", "documented default branch");
  assert.equal(vars.PUSH_REMOTE, "origin", "documented default remote");

  const blocklist = vars.PUSH_BLOCKLIST.split("\n").filter(Boolean);
  for (const keyFile of [".env", ".sandcastle/.env"]) {
    assert.ok(blocklist.includes(keyFile), `PUSH_BLOCKLIST must keep ${keyFile} (the fail-closed key default)`);
  }

  const gates = vars.PUSH_GATES.split("\n").filter(Boolean);
  assert.ok(gates.length >= 3, "the three bash entry points must stay gated");
  for (const gate of gates) {
    assert.match(gate, /^bash -n /, `PUSH_GATES lines are syntax checks, never executions: ${gate}`);
    const target = gate.replace(/^bash -n /, "");
    assert.ok(existsSync(resolve(ROOT, target)), `gated file must exist (rename lockstep): ${target}`);
  }

  // PUSH_SUITES is applied by the skill as an ERE over test paths — it must
  // compile (a broken regex would silently match nothing and skip the suite).
  const c = spawnSync("bash", ["-c", "printf 'unit\\nnpm test\\n' | grep -E -q -- \"$1\"", "ere", vars.PUSH_SUITES], { encoding: "utf8" });
  assert.equal(c.status, 0, `PUSH_SUITES must compile as an ERE: ${vars.PUSH_SUITES}`);
  assert.match(vars.PUSH_SUITES, /npm test/, "the suite gate must keep running npm test");
});
