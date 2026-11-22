import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ROOT } from "../../../harness/lib/shiptopo.mjs";

const HARNESS = join(ROOT, "bin", "lib", "test", "shipmanifest_test.sh");
const run = (dir, body) => spawnSync("bash", [HARNESS, dir, body], { encoding: "utf8" });
const touch = (dir, f) => { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), "x\n"); };

test("shipmanifest_remove deletes launcher and helper entries, prunes emptied subfolders and bin/lib", () => {
  const dir = mkdtempSync(join(tmpdir(), "shipremove-"));
  try {
    for (const f of ["bin/afk.sh", "bin/tui.sh", "bin/lib/platform.sh", "bin/lib/envchecklib/die.sh"]) touch(dir, f);
    const r = run(dir, "shipmanifest_remove");
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /removed bin\/afk\.sh \(launcher/);
    assert.match(r.stdout, /removed bin\/lib\/platform\.sh \(launcher helper/);
    for (const f of ["bin/afk.sh", "bin/tui.sh", "bin/lib/platform.sh", "bin/lib/envchecklib", "bin/lib"]) assert.equal(existsSync(join(dir, f)), false, f);
    assert.equal(existsSync(join(dir, "bin")), true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("shipmanifest_remove keeps folders that still hold foreign files and tolerates an empty tree", () => {
  const dir = mkdtempSync(join(tmpdir(), "shipremove-"));
  try {
    assert.equal(run(dir, "shipmanifest_remove").status, 0);
    touch(dir, "bin/lib/envchecklib/die.sh");
    touch(dir, "bin/lib/envchecklib/mine.sh");
    assert.equal(run(dir, "shipmanifest_remove").status, 0);
    assert.equal(existsSync(join(dir, "bin/lib/envchecklib/mine.sh")), true);
    assert.equal(existsSync(join(dir, "bin/lib/envchecklib/die.sh")), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("shipmanifest_remove_entry returns non-zero without output for a missing file", () => {
  const dir = mkdtempSync(join(tmpdir(), "shipremove-"));
  try {
    const r = run(dir, "shipmanifest_remove_entry bin/afk.sh; echo rc=$?");
    assert.match(r.stdout, /^rc=1$/m);
    assert.doesNotMatch(r.stdout, /removed/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
