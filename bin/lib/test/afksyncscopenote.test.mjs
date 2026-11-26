import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const LIB = resolve(import.meta.dirname, "..", "afksync.sh");

function runScopeNote(diffcovStderr) {
  const dir = mkdtempSync(join(tmpdir(), "scopenote-"));
  try {
    mkdirSync(join(dir, "afk-run", "src"), { recursive: true });
    writeFileSync(join(dir, "afk-run", "src", "diffcov.mjs"), `process.stderr.write(${JSON.stringify(diffcovStderr)} + "\\n");\n`);
    const git = "git -c user.email=a@b -c user.name=n";
    spawnSync("bash", ["-c", `git init -q -b main && ${git} add -A && ${git} commit -qm init && git branch afk/staging`], { cwd: dir });
    return spawnSync("bash", ["-c", `source "${LIB}"; afksync_scope_note`], { cwd: dir, encoding: "utf8" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("#1119 the scope note stays silent on the all-clear line", () => {
  const clear = runScopeNote("diffcov: pass — scope check only (no capture scored): 0 in-scope .mjs files need a measured capture, no untraceable shell");
  assert.equal(clear.stderr, "");
});

test("#1119 the scope note prints for a real untraceable refusal", () => {
  const refuse = runScopeNote("diffcov: refuse (untraceable) — untraceable: bin/x.sh — no tracer for shell outside bin/ at the boundary (needs a human landing)");
  assert.match(refuse.stderr, /advisory scope check/);
  assert.match(refuse.stderr, /untraceable: bin\/x\.sh/);
});
