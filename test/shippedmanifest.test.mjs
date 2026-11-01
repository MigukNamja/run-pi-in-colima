// Seam: the shipped-files manifest's single owner, bin/lib/shipmanifest.sh
// (#59, #152 phase C1) — one list of every file the installer installs into
// the target repo OUTSIDE .sandcastle/ (that directory is removed wholesale
// by --clean, so scaffold contents never appear in the manifest). Three
// consumers, one list, all calling the module:
//   1. the provisioning writer — afkslice.sh's ship step calls shipmanifest_
//      ship (adding to the list IS adding the writer — the #161 class is
//      structurally dead); the post-provision verify loop (launchers phase)
//      calls shipmanifest_verify and dies if any entry is missing;
//   2. the --clean uninstaller — removal calls shipmanifest_remove, so
//      uninstall removes exactly the manifest entries (the hand-copied
//      predecessor missed bin/lib/herdrrelease.sh, so the file survived
//      uninstall and the empty bin/lib lingered);
//   3. the --clean dirty-install confirm — the gate calls shipmanifest_
//      present; any present entry triggers the prompt.
//
// Catches: manifest drift (a shipped file known to the writer but not the
// manifest or vice versa), the herdrrelease.sh-survives-clean regression,
// a --clean that leaves shipped files or the bin/lib dir behind, a confirm
// gate that ignores shipped files, a second definition of the shipped set,
// docs that enumerate a stale subset of it.
// Misses: runtime provisioning behavior (needs docker) — covered by the
// installer's own post-provision verify loop.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const INSTALLER = resolve(import.meta.dirname, "..", "bin", "init-repo.sh");
const PHASE = resolve(import.meta.dirname, "..", "bin", "lib", "launchers.sh");
const MODULE = resolve(import.meta.dirname, "..", "bin", "lib", "shipmanifest.sh");
const AFKSLICE = resolve(import.meta.dirname, "..", "bin", "lib", "afkslice.sh");
const CLEAN = resolve(import.meta.dirname, "..", "bin", "lib", "clean.sh");
const README = resolve(import.meta.dirname, "..", "README.md");

const EXPECTED_SHIPPED = [
  "bin/afk.sh",
  "bin/tui.sh",
  "bin/lib/envcheck.sh",
  "bin/lib/herdrrelease.sh",
  "bin/lib/imagebuild.sh",
  "bin/lib/pimirror.sh",   // ADR-0010, #153: host-version pins for both images
  "bin/lib/nodedeps.sh",    // #138: shared-node_modules platform guard
  "bin/lib/tsname.sh",      // #242: tailnet-name label sanitizer
  "bin/lib/afksync.sh",     // #162: failed-sync recovery guide
  "bin/lib/afklog.awk",     // #179: AFK run-log decorator (awk, host-side)
  "bin/lib/afkmark.mjs",    // #266: byte-window marker re-chunker (node, file-tail-only)
  "bin/lib/afkreport.sh",   // #181: deterministic run-end issue report
  "bin/lib/afklogrotate.sh", // #233: rotate the finished AFK log at successful run end
];

test("manifest is defined exactly once and matches the shipped set (#59, #152 C1)", () => {
  const src = readFileSync(MODULE, "utf8");
  const defs = [...src.matchAll(/^SHIPMANIFEST_ENTRIES=\(/gm)];
  assert.equal(defs.length, 1, "the shipped set must be defined exactly once, in bin/lib/shipmanifest.sh");
  const m = src.match(/^SHIPMANIFEST_ENTRIES=\(([\s\S]*?)^\)/m);
  assert.ok(m, "SHIPMANIFEST_ENTRIES array must be closed by a lone ) at column 0");
  const entries = [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
  assert.deepEqual([...entries].sort(), [...EXPECTED_SHIPPED].sort(), "manifest entries drifted from the shipped set");
  assert.equal(new Set(entries).size, entries.length, "manifest must not contain duplicate entries");
  for (const e of entries) {
    assert.ok(!e.startsWith(".sandcastle/"), `manifest is for files OUTSIDE .sandcastle/ — found ${e}`);
  }
});

test("#152 C1 the writer IS the manifest — the launchers stay rendered, not copied", () => {
  // The #161 pin scanned four modules for literal cp lines; the ship step is
  // now one module iterating the one list, so that scan would be a tautology.
  // The lib-entry writer half is behavioral: "shipmanifest_ship copies every
  // lib entry" below. What stays static here: the launcher entries must keep
  // their render_template writers in the launchers phase (they are rendered,
  // never copied).
  const src = readFileSync(PHASE, "utf8");
  for (const f of EXPECTED_SHIPPED) {
    if (f.startsWith("bin/lib/")) continue;
    assert.ok(
      src.includes(`render_template ${f} `),
      `${f} is in the manifest but no phase renders it`,
    );
  }
});

// --- the module, driven offline (die/info are the host helpers, stubbed) ----

function runModule({ cwd, call }) {
  return spawnSync(
    "bash",
    [
      "-c",
      `set -euo pipefail\n` +
        `die() { printf '%s\\n' "ERROR: $*" >&2; exit 1; }\n` +
        `info() { printf '%s\\n' "$*"; }\n` +
        `source "${MODULE}"\n` +
        `${call}`,
    ],
    { encoding: "utf8", cwd },
  );
}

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
    const SRC = resolve(import.meta.dirname, "..", "bin");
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
    // Re-run with SRC_DIR pointing at the target's own bin: the same-file
    // guard must make every cp a no-op (set -e would abort an unguarded run).
    const r2 = runModule({ cwd: dir, call: `shipmanifest_ship "${join(dir, "bin")}"` });
    assert.equal(r2.status, 0, `re-run must be a same-file no-op: ${r2.stderr}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("shipmanifest_ship dies hard when a manifest entry has no source file", () => {
  const dir = mkdtempSync(join(tmpdir(), "shipmanifest-missing-"));
  try {
    // SRC_DIR with no lib/ at all: the first lib entry has no source.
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
    for (const f of EXPECTED_SHIPPED) writeFileSync(join(dir, f), "#!/usr/bin/env bash\n");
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
    for (const f of EXPECTED_SHIPPED) writeFileSync(join(dir, f), "#!/usr/bin/env bash\n");
    const r = runModule({ cwd: dir, call: "shipmanifest_remove" });
    assert.equal(r.status, 0, r.stderr);
    for (const f of EXPECTED_SHIPPED) {
      assert.ok(!existsSync(join(dir, f)), `${f} must be removed`);
    }
    assert.ok(!existsSync(join(dir, "bin", "lib")), "emptied bin/lib must not linger");
    assert.match(r.stdout, /removed bin\/afk\.sh \(launcher — bin\/init-repo\.sh itself is kept\)/);
    assert.match(r.stdout, /removed bin\/lib\/nodedeps\.sh \(launcher helper shipped by the installer\)/);
    // Absent entries are skipped silently — the removal leg is idempotent.
    const r2 = runModule({ cwd: dir, call: "shipmanifest_remove" });
    assert.equal(r2.status, 0, r2.stderr);
    assert.equal(r2.stdout, "", "second removal must be a silent no-op");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- the wiring: one owner, three consumers, no second definition ----------

test("the shipped set has one definition; the clean leg consumes the module (#152 C1)", () => {
  const src = readFileSync(INSTALLER, "utf8");
  assert.ok(!/^SHIPPED_FILES=\(/m.test(src), "init-repo must not define the shipped set — one owner: bin/lib/shipmanifest.sh");
  assert.ok(
    /^source "\$SCRIPT_DIR\/lib\/shipmanifest\.sh" \|\| \{ printf '%s\\n' "ERROR: missing/m.test(src),
    "init-repo must source shipmanifest.sh with the hard-exit guard (the clean leg's safety depends on it)",
  );
  // The clean leg lives in bin/lib/clean.sh since #152 phase C2 — the
  // consumption pins follow the call sites, not the old inline location.
  const csrc = readFileSync(CLEAN, "utf8");
  assert.ok(csrc.includes("shipmanifest_present"), "the --clean confirm gate must consume the module");
  assert.ok(csrc.includes("shipmanifest_remove"), "the --clean removal leg must consume the module");
});

test("all three consumers read the one owner, not hand-copied lists (#59, #152 C1)", () => {
  const lsrc = readFileSync(PHASE, "utf8");
  const asrc = readFileSync(AFKSLICE, "utf8");
  const csrc = readFileSync(CLEAN, "utf8");
  assert.ok(lsrc.includes("shipmanifest_verify"), "the launchers phase's verify loop must call shipmanifest_verify");
  assert.ok(asrc.includes("shipmanifest_ship"), "the AFK slice's ship step must call shipmanifest_ship");
  assert.ok(
    csrc.includes("shipmanifest_present") && csrc.includes("shipmanifest_remove"),
    "the clean leg (gate + removal) must consume the module — no hand-copied shipped list",
  );
  // Scan every file that could grow a hand-copied list, including the
  // installer that used to hold the inline leg.
  const loops = lsrc + asrc + csrc + readFileSync(INSTALLER, "utf8");
  assert.ok(
    !/for f in \$\{SHIPPED_FILES\[@\]/.test(loops),
    "the manifest array loops must be gone — the module owns iteration",
  );
  assert.ok(!/for L in bin\/afk\.sh bin\/tui\.sh/.test(loops), "the hand-copied launcher removal list must stay gone (manifest is the removal list)");
  assert.ok(!/rm -f bin\/lib\/envcheck\.sh/.test(loops), "the hand-copied envcheck removal must stay gone (manifest is the removal list)");
});

test("the docs defer to the module as the single owner — stale enumerations gone (#152 C1)", () => {
  const lsrc = readFileSync(PHASE, "utf8");
  const readme = readFileSync(README, "utf8");
  assert.ok(lsrc.includes("shipmanifest.sh"), "launchers.sh's header must point at shipmanifest.sh as the shipped-set owner");
  assert.ok(
    !/envcheck\/herdrrelease\/imagebuild/.test(lsrc),
    "the stale 3-of-6 enumeration in launchers.sh's header must be gone (a subset list is exactly the drift class)",
  );
  assert.ok(readme.includes("shipmanifest.sh"), "README must point at shipmanifest.sh as the authoritative shipped set");
  assert.ok(
    !/envcheck\.sh, herdrrelease\.sh/.test(readme),
    "the stale 2-of-6 enumeration in README must be gone (a subset list is exactly the drift class)",
  );
});

// --- behavioral: the real --clean path against a staged fixture ---------------

function makeFixture({ withHerdrrelease = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "shipped-fixture-"));
  spawnSync("git", ["init", "-q"], { cwd: dir });
  mkdirSync(join(dir, "bin", "lib"), { recursive: true });
  for (const f of EXPECTED_SHIPPED) {
    if (f === "bin/lib/herdrrelease.sh" && !withHerdrrelease) continue;
    writeFileSync(join(dir, f), "#!/usr/bin/env bash\n");
  }
  return dir;
}

function runClean(dir, args = ["--yes"]) {
  return spawnSync("bash", [INSTALLER, "--clean", ...args, dir], {
    encoding: "utf8",
    cwd: dir,
  });
}

test("--clean removes every shipped file — including herdrrelease.sh, which the pre-#59 list missed", () => {
  const dir = makeFixture();
  try {
    const r = runClean(dir);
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
  const dir = makeFixture({ withHerdrrelease: false });
  try {
    const r = runClean(dir, []);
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
    const r = runClean(dir, []);
    assert.equal(r.status, 0, `--clean on a fresh repo must not demand --yes: ${r.stderr}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
