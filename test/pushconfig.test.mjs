
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const CONFIG = resolve(ROOT, "push.config.sh");
const VARS = ["PUSH_BRANCH", "PUSH_REMOTE", "PUSH_GATES", "PUSH_SUITES", "PUSH_SKIP_PATTERNS", "PUSH_BLOCKLIST"];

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

  const c = spawnSync("bash", ["-c", "printf 'unit\\nnpm test\\n' | grep -E -q -- \"$1\"", "ere", vars.PUSH_SUITES], { encoding: "utf8" });
  assert.equal(c.status, 0, `PUSH_SUITES must compile as an ERE: ${vars.PUSH_SUITES}`);
  assert.match(vars.PUSH_SUITES, /npm test/, "the suite gate must keep running npm test");
});
