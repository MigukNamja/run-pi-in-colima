import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

/**
 * Seam: #373 — phase_key_gate (bin/lib/keygate.sh) appends its entries to
 * .sandcastle/.gitignore whenever absent, and that file is TRACKED, so an
 * entry missing from the committed copy makes every bin/init-repo.sh run
 * dirty the tree — a standing blocker of the end-of-run sync merge (the #187
 * shape). This pin proves the committed file is a fixed point of the real
 * phase's appends, the same guarantee test/dockerignore.test.mjs gives the
 * two .dockerignore files (which is why #291 and #373 are the same class
 * landing twice). The fixture copies the committed file from the working
 * tree — never an embedded copy — into a throwaway repo and runs the real
 * phase. The appends are unconditional (the -afk names are entries, not a
 * mode branch), so one run covers both slices.
 */
const ROOT = resolve(import.meta.dirname, "..");
const MODULE = resolve(ROOT, "bin", "lib", "keygate.sh");
const TRACKED = resolve(ROOT, ".sandcastle", ".gitignore");

const HOST = {
  providers: {
    greenpt: { baseUrl: "https://api.greenpt.invalid/v1", apiKey: "${GREENPT_API_KEY}", models: [{ id: "glm-5.3-flash" }] },
  },
};

function fixtureRepo(gitignore) {
  const dir = mkdtempSync(join(tmpdir(), "gitignore-"));
  const home = join(dir, "pihome");
  mkdirSync(join(home, ".pi", "agent"), { recursive: true });
  writeFileSync(join(home, ".pi", "agent", "models.json"), JSON.stringify(HOST, null, 2) + "\n");
  mkdirSync(join(dir, ".sandcastle"), { recursive: true });
  writeFileSync(join(dir, ".sandcastle", ".gitignore"), gitignore);
  copyFileSync(resolve(ROOT, ".sandcastle", "proxylifecycle.mjs"), join(dir, ".sandcastle", "proxylifecycle.mjs"));
  copyFileSync(resolve(ROOT, ".sandcastle", "forwards.mjs"), join(dir, ".sandcastle", "forwards.mjs"));
  return dir;
}

function runPhase(repo) {
  const script = [
    "set -euo pipefail",
    `cd ${JSON.stringify(repo)}`,
    'die() { printf \'%s\\n\' "ERROR: $*" >&2; exit 9; }',
    'info() { printf \'INFO: %s\\n\' "$*"; }',
    'warn() { printf \'WARN: %s\\n\' "$*"; }',
    'have() { command -v "$1" >/dev/null 2>&1; }',
    `HOME=${JSON.stringify(join(repo, "pihome"))}`,
    `REPO=${JSON.stringify(repo)}`,
    "MODEL=greenpt/glm-5.3-flash",
    "MODEL_EXPLICIT=1",
    "THINKING=off",
    `source ${JSON.stringify(MODULE)}`,
    "phase_key_gate",
  ].join("\n");
  return spawnSync("bash", ["-c", script], { encoding: "utf8" });
}

test("#428: the appends are idempotent — a second run adds no line twice", () => {
  const committed = readFileSync(TRACKED, "utf8");
  const dir = fixtureRepo(committed);
  try {
    const first = runPhase(dir);
    assert.equal(first.status, 0, `phase_key_gate must run clean offline: ${first.stderr}`);
    const afterFirst = readFileSync(join(dir, ".sandcastle", ".gitignore"), "utf8");
    const second = runPhase(dir);
    assert.equal(second.status, 0, `the second run must stay green: ${second.stderr}`);
    assert.equal(
      readFileSync(join(dir, ".sandcastle", ".gitignore"), "utf8"),
      afterFirst,
      "the second run must not append any line — every entry is already present, so no entry is ever added twice",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the committed .sandcastle/.gitignore is a fixed point of phase_key_gate's appends (#373)", () => {
  const committed = readFileSync(TRACKED, "utf8");
  const committedLines = committed.split("\n");
  const dir = fixtureRepo(committed);
  try {
    const r = runPhase(dir);
    assert.equal(r.status, 0, `phase_key_gate must run clean offline: ${r.stderr}`);
    const merged = readFileSync(join(dir, ".sandcastle", ".gitignore"), "utf8");
    const added = merged.split("\n").filter((l) => l !== "" && !committedLines.includes(l));
    assert.equal(
      merged,
      committed,
      added.length
        ? `the committed .sandcastle/.gitignore is not a fixed point of phase_key_gate's appends — ` +
          `every bin/init-repo.sh run re-dirties the tracked file (the #187 sync-refusal shape); ` +
          `the phase appends lines the committed copy lacks: ${added.join(", ")} — ` +
          `add the named lines to the tracked .sandcastle/.gitignore`
        : `the committed .sandcastle/.gitignore is not a fixed point of phase_key_gate's appends — ` +
          `the run rewrote it without adding a missing entry (ordering/whitespace drift)`,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
