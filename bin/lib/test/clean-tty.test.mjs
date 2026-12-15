import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeCleanFixture, runClean } from "../../../harness/lib/cleankit.mjs";
import { runCleanOnTty } from "../../../harness/lib/cleanenvkit.mjs";

test("clean_confirm seam: on a TTY, anything but the word 'uninstall' aborts with exit 0 and removes nothing", () => {
  const dir = makeCleanFixture();
  try {
    const { status, out } = runCleanOnTty(dir, "no");
    assert.equal(status, 0, `an aborted confirm must exit 0 — got ${status}: ${out}`);
    assert.ok(out.includes('Type "uninstall" to proceed, anything else to abort:'), `the prompt must render: ${out}`);
    assert.ok(out.includes("aborted — nothing was removed"), `the abort note must render: ${out}`);
    assert.ok(!out.includes("Uninstalling the sandcastle scaffold"), "the run must stop before any removal step");
    assert.ok(existsSync(join(dir, ".sandcastle")), "abort must remove nothing: .sandcastle/ survives");
    assert.ok(existsSync(join(dir, ".dockerignore")), "abort must remove nothing: .dockerignore survives");
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    assert.equal(pkg.scripts.afk, "bin/afk.sh", "abort must remove nothing: package.json untouched");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("clean_confirm seam: on a TTY, the exact word 'uninstall' proceeds to a complete uninstall", () => {
  const dir = makeCleanFixture();
  try {
    const { status, out } = runCleanOnTty(dir, "uninstall");
    assert.equal(status, 0, `a confirmed clean must exit 0 — got ${status}: ${out}`);
    assert.ok(!out.includes("aborted — nothing was removed"), "the accept word must not abort");
    assert.ok(out.includes("uninstall complete"), `the run must reach the clean verdict: ${out}`);
    assert.ok(!existsSync(join(dir, ".sandcastle")), "the confirmed run must remove .sandcastle/");
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    assert.equal(pkg.scripts.afk, undefined, "the confirmed run must remove the installer-added scripts");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("clean_remove_scaffold seam: pi-sessions/ inside the scaffold warns that history is unrecoverable and still removes the directory", () => {
  const dir = makeCleanFixture();
  try {
    mkdirSync(join(dir, ".sandcastle", "pi-sessions"), { recursive: true });
    writeFileSync(join(dir, ".sandcastle", "pi-sessions", "s1.jsonl"), "{}\n");
    const r = runClean(dir);
    assert.equal(r.status, 0, `--clean failed: ${r.stderr}`);
    const combined = r.stdout + r.stderr;
    assert.ok(
      combined.includes(".sandcastle/pi-sessions/ is being deleted — sandbox session history (-c / -r) is not recoverable."),
      `the unrecoverable-history warning must fire: ${combined}`,
    );
    assert.ok(!existsSync(join(dir, ".sandcastle")), "the scaffold must go anyway");
    assert.ok(combined.includes("removed .sandcastle/"), "the removal note must still render");
    assert.ok(combined.includes("uninstall complete"), "the run completes cleanly");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
