// Seam: bin/init-repo.sh option parsing (issue #45, M15).
// A value-taking option given as the FINAL argument (`bin/init-repo.sh
// --model`) crashed inside bash itself — `line N: $2: unbound variable`
// (set -u) — instead of dying with a proper, readable error on a CLI surface
// the README documents.
//
// Spec, independent of the implementation:
//   - each of the four value-taking options (--model, --thinking,
//     --template, --issue-tracker) as the last argument exits non-zero with
//     a clear "needs a value" message and NO unbound-variable crash trace;
//   - normal usage is unchanged: `--model <value> <repo>` consumes the value
//     and proceeds into the installer's normal validation (here: a plain
//     non-git temp dir → the usual "not a git repository" die).
//
// Safe to drive the REAL installer: the arg loop runs before any writes and
// before the docker/.env gates — every case here ends in a die/usage exit.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const INSTALLER = resolve(import.meta.dirname, "..", "bin", "init-repo.sh");

for (const flag of ["--model", "--thinking", "--template", "--issue-tracker"]) {
  test(`trailing ${flag} exits non-zero with a clear message, no crash trace`, () => {
    const r = spawnSync("bash", [INSTALLER, flag], { encoding: "utf8" });
    assert.notEqual(r.status, 0, "must exit non-zero");
    const out = `${r.stderr}${r.stdout}`;
    assert.ok(!out.includes("unbound variable"), `must not leak a bash crash trace; got: ${out}`);
    assert.match(out, new RegExp(`${flag} needs a value`), `must say the flag needs a value; got: ${out}`);
  });
}

test("normal usage unchanged: --model <value> <repo> consumes the value and validates normally", () => {
  const dir = mkdtempSync(join(tmpdir(), "argparse-")); // deliberately NOT a git repo
  try {
    const r = spawnSync("bash", [INSTALLER, "--model", "glm-x", dir], { encoding: "utf8" });
    assert.notEqual(r.status, 0);
    const out = `${r.stderr}${r.stdout}`;
    assert.ok(!out.includes("unbound variable"), `no crash trace; got: ${out}`);
    assert.match(out, /not a git repository/, "the value must be consumed and the repo path validated normally");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
