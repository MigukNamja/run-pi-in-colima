// Seam: the installer's launchers phase (slice ③ of the installer split,
// #129 — the shape slices ① and ② proved in bin/lib/afkslice.sh and
// bin/lib/interactiveslice.sh). The launcher renders, their secret-literal
// gate and the post-provision shipped-files verify loop move from
// bin/init-repo.sh (and the afk.sh render from the AFK phase module) into
// bin/lib/launchers.sh (installer-private: never shipped, never in the
// manifest), behind ONE entry function:
//
//   phase_launchers
//
// Explicit args in: none — the phase's inputs are the config globals
// (PK_REQUIRED_LIST for the renders, SCRIPT_DIR for the tpls), documented in
// the module header. The shipped set it verifies is bin/lib/shipmanifest.sh's
// (#152 C1) — the harness stages exactly that list, not a private copy.
// Ordering constraint (module header too): launchers render only after both
// slices' artifacts exist — the orchestrator's sequence enforces it; the
// phase assumes it. The bin/lib ship step is shipmanifest_ship in the AFK
// phase module (one owner, #152 C1) — the launchers source those libs at
// runtime; the module verifies they exist by then.
//
// Gate coverage: the phase gates BOTH generated launchers. bin/afk.sh was
// already gated (the AFK gate call carried it); bin/tui.sh joins — strict
// coverage growth, zero rendered-byte change. The AFK gate call drops the
// launcher file-arg (it renders later now); the interactive gate call site
// (Dockerfile + tui.mts) stays installer-side.
//
// Offline proof: rendering + verify are pure file work — fixture repo with
// the shipped libs in bin/lib/, goldens from test/fixtures/templates/ (the
// frozen byte-pins this repo already maintains), dynamic stub of the per-file
// matcher to prove the gate wires over both launchers.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const MODULE = resolve(ROOT, "bin", "lib", "launchers.sh");
const MANIFEST = resolve(ROOT, "bin", "lib", "shipmanifest.sh");
const GOLDENS = resolve(ROOT, "test", "fixtures", "templates");
const LIBS = resolve(ROOT, "bin", "lib");

const KEYS = "GREENPT_API_KEY KAPITSA_API_KEY TENSORX_API_KEY";
// The module's own lib entries — the fixture stages exactly what the verify
// loop (shipmanifest_verify) demands, parsed from the single owner.
const SHIPPED_LIBS = [...readFileSync(MANIFEST, "utf8").match(/^SHIPMANIFEST_ENTRIES=\(([\s\S]*?)^\)/m)[1].matchAll(/"([^"]+)"/g)]
  .map((x) => x[1])
  .filter((f) => f.startsWith("bin/lib/"));

function fixtureRepo({ missing = null, legacy = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "launchers-"));
  mkdirSync(join(dir, ".sandcastle"), { recursive: true });
  mkdirSync(join(dir, "bin", "lib"), { recursive: true });
  for (const f of SHIPPED_LIBS) {
    copyFileSync(join(ROOT, f), join(dir, f));
  }
  if (missing) rmSync(join(dir, missing), { force: true });
  if (legacy) {
    writeFileSync(join(dir, ".sandcastle", "pi-tui.sh"), "#!/bin/sh\n# legacy\n");
    writeFileSync(join(dir, ".sandcastle", "afk.sh"), "#!/bin/sh\n# legacy\n");
  }
  return dir;
}

function runPhase(repo) {
  const buckets = join(repo, "buckets.txt");
  const script = [
    "set -euo pipefail",
    `cd ${JSON.stringify(repo)}`,
    'die() { printf \'%s\\n\' "ERROR: $*" >&2; exit 9; }',
    'info() { :; }',
    'warn() { :; }',
    // Since #142 the phase module brings the gate itself (it sources
    // secretgate.sh), so the recorder cannot pre-empt the wrapper — it shadows
    // the per-file MATCHER instead: the real gate and its die policy run end
    // to end, and the files handed to the matcher are the files it gates.
    // Nothing trips: the rendered launchers are clean, the matcher is stubbed.
    'GATED=""',
    `SCRIPT_DIR=${JSON.stringify(resolve(ROOT, "bin"))}`,
    `PK_REQUIRED_LIST=${JSON.stringify(KEYS)}`,
    `source ${JSON.stringify(MODULE)}`,
    'secret_literal_in() { GATED="$GATED|$1"; return 1; }',
    'phase_launchers',
    '{ printf "gated=%s\\n" "${GATED:-}"; } > ' + JSON.stringify(buckets),
  ].join("\n");
  return { r: spawnSync("bash", ["-c", script], { encoding: "utf8" }), buckets };
}

const readBucket = (txt, key) => {
  const line = txt.split("\n").find((l) => l.startsWith(key + "="));
  return line ? line.slice(key.length + 1) : "";
};

test("#129: both launchers render byte-identical to the frozen goldens, executable", () => {
  const repo = fixtureRepo();
  try {
    const { r } = runPhase(repo);
    assert.equal(r.status, 0, `phase must succeed offline: ${r.stderr}`);
    assert.ok(readFileSync(join(repo, "bin", "tui.sh")).equals(readFileSync(join(GOLDENS, "tui.sh.golden"))), "bin/tui.sh must equal the frozen tui.sh.golden");
    assert.ok(readFileSync(join(repo, "bin", "afk.sh")).equals(readFileSync(join(GOLDENS, "afk.sh.golden"))), "bin/afk.sh must equal the frozen afk.sh.golden");
    for (const f of ["bin/tui.sh", "bin/afk.sh"]) {
      const st = spawnSync("test", ["-x", join(repo, f)]);
      assert.equal(st.status, 0, `${f} must be executable`);
    }
    // The rendered launcher carries the module-owned key gate (#126 seam).
    assert.match(readFileSync(join(repo, "bin", "afk.sh"), "utf8"), /env_check_permissions "\$ENVF"/, "the rendered launcher must carry the module-owned key gate");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("#129: the gate wires over BOTH generated launchers", () => {
  const repo = fixtureRepo();
  try {
    const { r, buckets } = runPhase(repo);
    assert.equal(r.status, 0, `phase must succeed offline: ${r.stderr}`);
    const gated = readBucket(readFileSync(buckets, "utf8"), "gated");
    assert.match(gated, /bin\/afk\.sh/, "bin/afk.sh must pass through the secret-literal gate");
    assert.match(gated, /bin\/tui\.sh/, "bin/tui.sh must pass through the secret-literal gate (coverage joins afk.sh, #129)");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("#129: legacy .sandcastle launcher paths migrate (removed, with the move note)", () => {
  const repo = fixtureRepo({ legacy: true });
  try {
    const { r } = runPhase(repo);
    assert.equal(r.status, 0, `phase must succeed offline: ${r.stderr}`);
    assert.ok(!existsSync(join(repo, ".sandcastle", "pi-tui.sh")), ".sandcastle/pi-tui.sh must be removed (moved to bin/tui.sh, #22)");
    assert.ok(!existsSync(join(repo, ".sandcastle", "afk.sh")), ".sandcastle/afk.sh must be removed (moved to bin/afk.sh, #21)");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("#129: the post-provision verify loop refuses a missing shipped artifact", () => {
  const repo = fixtureRepo({ missing: "bin/lib/envcheck.sh" });
  try {
    const { r } = runPhase(repo);
    assert.notEqual(r.status, 0, "a missing shipped file must die (provisioning incomplete)");
    assert.match(r.stderr, /provisioning incomplete: bin\/lib\/envcheck\.sh/, "the refusal must name the missing file");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("#129: a broken launcher render dies fail-closed", () => {
  const repo = fixtureRepo();
  try {
    const script = [
      "set -euo pipefail",
      `cd ${JSON.stringify(repo)}`,
      'die() { printf \'%s\\n\' "ERROR: $*" >&2; exit 9; }',
      'info() { :; }',
      'warn() { :; }',
      `SCRIPT_DIR=${JSON.stringify(repo + "/nowhere")}`,
      `PK_REQUIRED_LIST=${JSON.stringify(KEYS)}`,
      `source ${JSON.stringify(MODULE)}`,
      'phase_launchers',
    ].join("\n");
    const r = spawnSync("bash", ["-c", script], { encoding: "utf8" });
    assert.notEqual(r.status, 0, "a missing template must die, not render garbage");
    assert.match(r.stderr, /ERROR: /, "the refusal must carry the host die() banner");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
