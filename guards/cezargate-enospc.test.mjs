import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

function fixture(verifyBody) {
  const root = mkdtempSync(join(tmpdir(), "cezargate-"));
  mkdirSync(join(root, "vito/cezar"), { recursive: true });
  mkdirSync(join(root, ".github/scripts"), { recursive: true });
  mkdirSync(join(root, "tmp"));
  cpSync("vito/cezar/cezar-gate.sh", join(root, "vito/cezar/cezar-gate.sh"));
  writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { gate: "x" } }));
  writeFileSync(join(root, "tmp/fork.sha"), "abc\n");
  writeFileSync(join(root, "tmp/step-baseline.txt"), "");
  writeFileSync(join(root, ".github/scripts/verify-local.sh"), verifyBody);
  return root;
}

function scoped(root) {
  return spawnSync("bash", ["vito/cezar/cezar-gate.sh", "scoped"], { cwd: root, encoding: "utf8" });
}

const LIST = 'if [ "$1" = --list ]; then echo suite; exit 0; fi\n';

test("an ENOSPC suite failure exits 75 with an environment-failure message", () => {
  const root = fixture(LIST + 'echo "domains: ENOSPC: no space left on device, write"; exit 1\n');
  const r = scoped(root);
  assert.equal(r.status, 75, r.stdout + r.stderr);
  assert.match(r.stderr, /ENVIRONMENT FAILURE/);
});

test("an ordinary step failure still exits 1", () => {
  const root = fixture(LIST + "echo boom; exit 1\n");
  const r = scoped(root);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /step suite failed/);
});

test("the gate points TMPDIR and VERIFY_LOG under the workspace tmp/", () => {
  const root = fixture(LIST + 'echo "$TMPDIR $VERIFY_LOG" > "$PWD/tmp/seen.txt"; exit 0\n');
  const r = scoped(root);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const seen = readFileSync(join(root, "tmp/seen.txt"), "utf8");
  assert.ok(seen.split(" ").every((p) => p.trim().startsWith(join(root, "tmp/gate-tmp"))), seen);
});
