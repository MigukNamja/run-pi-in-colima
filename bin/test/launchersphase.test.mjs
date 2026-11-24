
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { writeStampValues } from "../../harness/lib/stampvalues.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..");
const MODULE = resolve(ROOT, "bin", "lib", "launchers.sh");
const MANIFEST = resolve(ROOT, "bin", "lib", "slice", "shipmanifest.sh");
const GOLDENS = resolve(ROOT, "harness", "fixtures", "templates");
const LIBS = resolve(ROOT, "bin", "lib");

const KEYS = "GREENPT_API_KEY KAPITSA_API_KEY TENSORX_API_KEY";
const SHIPPED_LIBS = [...readFileSync(MANIFEST, "utf8").match(/^SHIPMANIFEST_ENTRIES=\(([\s\S]*?)^\)/m)[1].matchAll(/"([^"]+)"/g)]
  .map((x) => x[1])
  .filter((f) => f.startsWith("bin/lib/"));

function fixtureRepo({ missing = null, legacy = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "launchers-"));
  mkdirSync(join(dir, ".sandcastle"), { recursive: true });
  mkdirSync(join(dir, "bin", "lib"), { recursive: true });
  for (const lib of ["envchecklib", "image/pimirrorlib", "afkreportlib", "image/imagebuildlib"]) mkdirSync(join(dir, "bin", "lib", lib), { recursive: true });
  for (const f of SHIPPED_LIBS) {
    copyFileSync(join(ROOT, f), join(dir, f));
  }
  writeStampValues(join(dir, "bin", "lib", "image", "pimirrorlib"));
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
    assert.match(readFileSync(join(repo, "bin", "afk.sh"), "utf8"), /^launcher_preflight$/m, "the rendered launcher must carry the module-owned no-argument preflight (#357: the store derives the key names)");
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
