// Seam: the shipped-files manifest in bin/init-repo.sh (#59) — one list of
// every file the installer installs into the target repo OUTSIDE .sandcastle/
// (that directory is removed wholesale by --clean, so scaffold contents never
// appear in the manifest). Three consumers, one list:
//   1. the provisioning writer — post-provision verify loop dies if any
//      manifest entry is missing;
//   2. the --clean uninstaller — removes exactly the manifest entries (the
//      hand-copied predecessor missed bin/lib/herdrrelease.sh, so the file
//      survived uninstall and the empty bin/lib lingered);
//   3. the --clean dirty-install confirm — any present entry triggers the
//      prompt.
//
// Catches: manifest drift (a shipped file known to the writer but not the
// manifest or vice versa), the herdrrelease.sh-survives-clean regression,
// a --clean that leaves shipped files or the bin/lib dir behind, a confirm
// gate that ignores shipped files.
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

const EXPECTED_SHIPPED = [
  "bin/afk.sh",
  "bin/tui.sh",
  "bin/lib/envcheck.sh",
  "bin/lib/herdrrelease.sh",
  "bin/lib/imagebuild.sh",
  "bin/lib/pimirror.sh",   // ADR-0010, #153: host-version pins for both images
  "bin/lib/nodedeps.sh",    // #138: shared-node_modules platform guard
  "bin/lib/afksync.sh",     // #162: failed-sync recovery guide
];

test("manifest is defined exactly once and matches the shipped set (#59)", () => {
  const src = readFileSync(INSTALLER, "utf8");
  const defs = [...src.matchAll(/^SHIPPED_FILES=\(/gm)];
  assert.equal(defs.length, 1, "SHIPPED_FILES must be defined exactly once in bin/init-repo.sh");
  const m = src.match(/^SHIPPED_FILES=\(([\s\S]*?)^\)/m);
  assert.ok(m, "SHIPPED_FILES array must be closed by a lone ) at column 0");
  const entries = [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
  assert.deepEqual([...entries].sort(), [...EXPECTED_SHIPPED].sort(), "manifest entries drifted from the shipped set");
  assert.equal(new Set(entries).size, entries.length, "manifest must not contain duplicate entries");
  for (const e of entries) {
    assert.ok(!e.startsWith(".sandcastle/"), `manifest is for files OUTSIDE .sandcastle/ — found ${e}`);
  }
});

test("#161 every manifest entry has a provisioning writer — cp (bin/lib) or render_template (launchers)", () => {
  // Consumer 1 of 3 (the verify loop) catches a missing writer only at real-
  // install time, and no fresh install had run since the phase split — so
  // bin/lib/nodedeps.sh sat in the manifest since #138 with NO writer and
  // every fresh install died at the verify loop ("provisioning incomplete").
  // This pins the writer half statically for the CURRENT module set: a
  // manifest entry without a provisioning writer fails here, before any
  // install. Scope note: it matches literal writer lines in the four modules
  // listed below — a writer added in a NEW provisioning module must be added
  // to that list, and reachability (right phase, live branch) is only
  // enforced by the verify loop at install time.
  const src = [
    INSTALLER,
    resolve(import.meta.dirname, "..", "bin", "lib", "afkslice.sh"),
    resolve(import.meta.dirname, "..", "bin", "lib", "interactiveslice.sh"),
    resolve(import.meta.dirname, "..", "bin", "lib", "launchers.sh"),
  ].map((p) => readFileSync(p, "utf8")).join("\n");
  for (const f of EXPECTED_SHIPPED) {
    const base = f.split("/").pop();
    if (f.startsWith("bin/lib/")) {
      assert.ok(
        src.includes(`cp "$SCRIPT_DIR/lib/${base}" bin/lib/${base}`),
        `${f} is in the manifest but no provisioning module copies it — add the ship line (the verify loop only catches this at install time)`,
      );
    } else {
      assert.ok(
        src.includes(`render_template ${f} `),
        `${f} is in the manifest but no phase renders it`,
      );
    }
  }
});

test("all three consumers read the manifest, not hand-copied lists (#59)", () => {
  // #129: the verify consumer moved into the launchers phase module; confirm
  // + removal stay installer-side.
  const src = readFileSync(INSTALLER, "utf8") + "\n" + readFileSync(PHASE, "utf8");
  const uses = [...src.matchAll(/\$\{SHIPPED_FILES\[@\]\+"\$\{SHIPPED_FILES\[@\]\}"\}/g)].length;
  assert.ok(uses >= 3, `expected the manifest consumed by confirm + removal + verify (>=3 sites), found ${uses}`);
  assert.ok(
    !/for L in bin\/afk\.sh bin\/tui\.sh/.test(src),
    "the hand-copied launcher removal list must be gone (manifest is the removal list)",
  );
  assert.ok(
    !/rm -f bin\/lib\/envcheck\.sh/.test(src),
    "the hand-copied envcheck removal must be gone (manifest is the removal list)",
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
