import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const SCRIPT = resolve(import.meta.dirname, "../verify-local.sh");

test("verify-local removes its own stale scratch files and keeps fresh ones", () => {
  const tmp = mkdtempSync(join(tmpdir(), "vlsweep-"));
  try {
    const stale = join(tmp, "verify-local-OLD.log.soft");
    const fresh = join(tmp, "verify-local-NEW.log");
    const foreign = join(tmp, "other-OLD");
    for (const p of [stale, fresh, foreign]) writeFileSync(p, "x");
    const old = new Date(Date.now() - 120 * 60 * 1000);
    utimesSync(stale, old, old);
    utimesSync(foreign, old, old);
    spawnSync("bash", [SCRIPT, "--only", "soft"], { env: { ...process.env, TMPDIR: tmp }, encoding: "utf8" });
    assert.equal(existsSync(stale), false);
    assert.equal(existsSync(fresh), true);
    assert.equal(existsSync(foreign), true);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
