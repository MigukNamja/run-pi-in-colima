import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { writeStampValues } from "../../harness/lib/stampvalues.mjs";
import { EXPECTED_SHIPPED } from "./shippedmanifest-fixture.mjs";
import { runModule } from "./shippedmanifest-helpers.mjs";

test("shipmanifest_entries prints exactly the shipped set", () => {
  const dir = mkdtempSync(join(tmpdir(), "shipmanifest-entries-"));
  try {
    const r = runModule({ cwd: dir, call: "shipmanifest_entries" });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.stdout.trim().split("\n"), EXPECTED_SHIPPED);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("shipmanifest_ship copies every lib entry byte-identical, skips the rendered launchers, and no-ops on a re-run", () => {
  const dir = mkdtempSync(join(tmpdir(), "shipmanifest-ship-"));
  try {
    const SRC = resolve(import.meta.dirname, "..", "..", "bin");
    const r = runModule({ cwd: dir, call: `shipmanifest_ship "${SRC}"` });
    assert.equal(r.status, 0, r.stderr);
    for (const f of EXPECTED_SHIPPED) {
      if (!f.startsWith("bin/lib/")) continue;
      assert.ok(existsSync(join(dir, f)), `${f} must be written by the ship step`);
      assert.equal(
        readFileSync(join(dir, f), "utf8"),
        readFileSync(join(SRC, f.slice("bin/".length)), "utf8"),
        `${f} must be copied byte-identical`,
      );
    }
    for (const f of ["bin/afk.sh", "bin/tui.sh"]) {
      assert.ok(!existsSync(join(dir, f)), `${f} is rendered by the launchers phase — the ship step must not copy it`);
    }
    const r2 = runModule({ cwd: dir, call: `shipmanifest_ship "${join(dir, "bin")}"` });
    assert.equal(r2.status, 0, `re-run must be a same-file no-op: ${r2.stderr}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("shipmanifest_ship dies hard when a manifest entry has no source file", () => {
  const dir = mkdtempSync(join(tmpdir(), "shipmanifest-missing-"));
  try {
    const r = runModule({ cwd: dir, call: `shipmanifest_ship "${dir}"` });
    assert.notEqual(r.status, 0, "a manifest entry with no source must fail the run, not silently skip");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("shipmanifest_present: rc 1 on nothing, rc 0 on any one entry", () => {
  const dir = mkdtempSync(join(tmpdir(), "shipmanifest-present-"));
  try {
    assert.notEqual(runModule({ cwd: dir, call: "shipmanifest_present" }).status, 0, "empty repo: present must be rc 1");
    mkdirSync(join(dir, "bin", "lib"), { recursive: true });
    writeFileSync(join(dir, "bin", "lib", "envcheck.sh"), "#!/usr/bin/env bash\n");
    assert.equal(runModule({ cwd: dir, call: "shipmanifest_present" }).status, 0, "one present entry: present must be rc 0");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("shipmanifest_verify: silent on complete, pinned wording on any missing entry", () => {
  const dir = mkdtempSync(join(tmpdir(), "shipmanifest-verify-"));
  try {
    mkdirSync(join(dir, "bin", "lib"), { recursive: true });
    for (const lib of ["envchecklib", "image/pimirrorlib", "afkreportlib", "image/imagebuildlib"]) mkdirSync(join(dir, "bin", "lib", lib), { recursive: true });
    for (const f of EXPECTED_SHIPPED) writeFileSync(join(dir, f), "#!/usr/bin/env bash\n");
    writeStampValues(join(dir, "bin", "lib", "image", "pimirrorlib"));
    const ok = runModule({ cwd: dir, call: "shipmanifest_verify" });
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(ok.stdout, "", "verify must be silent on success — the run continues to the done banner");
    rmSync(join(dir, "bin", "lib", "nodedeps.sh"));
    const bad = runModule({ cwd: dir, call: "shipmanifest_verify" });
    assert.notEqual(bad.status, 0);
    assert.equal(
      bad.stderr,
      "ERROR: provisioning incomplete: bin/lib/nodedeps.sh missing after the run (bug in bin/init-repo.sh — please report).\n",
      "the refusal wording is pinned byte-exact",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("shipmanifest_remove: removes every present entry with pinned reporting, empties bin/lib", () => {
  const dir = mkdtempSync(join(tmpdir(), "shipmanifest-remove-"));
  try {
    mkdirSync(join(dir, "bin", "lib"), { recursive: true });
    for (const lib of ["envchecklib", "image/pimirrorlib", "afkreportlib", "image/imagebuildlib"]) mkdirSync(join(dir, "bin", "lib", lib), { recursive: true });
    for (const f of EXPECTED_SHIPPED) writeFileSync(join(dir, f), "#!/usr/bin/env bash\n");
    const r = runModule({ cwd: dir, call: "shipmanifest_remove" });
    assert.equal(r.status, 0, r.stderr);
    for (const f of EXPECTED_SHIPPED) {
      assert.ok(!existsSync(join(dir, f)), `${f} must be removed`);
    }
    assert.ok(!existsSync(join(dir, "bin", "lib")), "emptied bin/lib must not linger");
    assert.match(r.stdout, /removed bin\/afk\.sh \(launcher — bin\/init-repo\.sh itself is kept\)/);
    assert.match(r.stdout, /removed bin\/lib\/nodedeps\.sh \(launcher helper shipped by the installer\)/);
    const r2 = runModule({ cwd: dir, call: "shipmanifest_remove" });
    assert.equal(r2.status, 0, r2.stderr);
    assert.equal(r2.stdout, "", "second removal must be a silent no-op");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

