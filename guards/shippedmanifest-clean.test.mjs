import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { EXPECTED_SHIPPED, shippedClean, shippedFixture } from "./shippedmanifest-fixture.mjs";

test("--clean removes every shipped file — including herdrrelease.sh, which the pre-#59 list missed", () => {
  const dir = shippedFixture();
  try {
    const r = shippedClean(dir);
    assert.equal(r.status, 0, `--clean failed: ${r.stderr}`);
    for (const f of EXPECTED_SHIPPED) {
      assert.ok(!existsSync(join(dir, f)), `${f} must be removed (shipped-files manifest)`);
    }
    assert.ok(!existsSync(join(dir, "bin", "lib")), "emptied bin/lib must not linger");
    assert.match(r.stdout, /bin\/lib\/herdrrelease\.sh/, "removal of the launcher helper must be reported");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("any present shipped file triggers the --clean confirm (non-TTY without --yes aborts)", () => {
  const dir = shippedFixture({ withHerdrrelease: false });
  try {
    const r = shippedClean(dir, []);
    assert.notEqual(r.status, 0, "non-TTY --clean without --yes must abort when shipped files exist");
    assert.match(r.stderr, /--yes/, "abort message must point at --yes");
    assert.ok(existsSync(join(dir, "bin", "afk.sh")), "abort must remove nothing");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("nothing shipped and no scaffold: --clean proceeds without --yes (nothing to confirm)", () => {
  const dir = mkdtempSync(join(tmpdir(), "shipped-empty-"));
  try {
    spawnSync("git", ["init", "-q"], { cwd: dir });
    const r = shippedClean(dir, []);
    assert.equal(r.status, 0, `--clean on a fresh repo must not demand --yes: ${r.stderr}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
