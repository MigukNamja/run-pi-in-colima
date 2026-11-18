import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MODULE } from "../../../harness/lib/afkslicefixture.mjs";

test("#528 afkslice_decide_build takes the build arm when --skip-build is unset (image_ensure runs, smoke-tagged)", () => {
  const repo = mkdtempSync(join(tmpdir(), "afkslice-decide-"));
  try {
    mkdirSync(join(repo, ".sandcastle"), { recursive: true });
    const script = [
      "set -euo pipefail",
      `cd ${JSON.stringify(repo)}`,
      'die() { printf \'%s\\n\' "ERROR: $*" >&2; exit 9; }',
      'info() { :; }',
      'warn() { :; }',
      `source ${JSON.stringify(MODULE)}`,
      'ENSURE_ARGS=""',
      'ENSURE_SMOKE=""',
      'render_entrypoint() { :; }',
      'image_hash_compute() { printf "hashabc"; }',
      'image_ensure() { ENSURE_SMOKE="${IMAGE_SMOKE:-}"; ENSURE_ARGS="$*"; }',
      'AFK_DF=.sandcastle/Dockerfile.afk',
      'IMAGE_AFK=sandcastle:fixture-afk',
      'SKIP_BUILD=0',
      'afkslice_decide_build',
      '{ printf "smoke=%s\\nargs=%s\\n" "$ENSURE_SMOKE" "$ENSURE_ARGS"; } > buckets.txt',
      "",
    ].join("\n");
    const r = spawnSync("bash", ["-c", script], { encoding: "utf8", env: { ...process.env, PATH: process.env.PATH } });
    assert.equal(r.status, 0, `decide_build must pass: ${r.stderr}`);
    const out = readFileSync(join(repo, "buckets.txt"), "utf8");
    assert.match(out, /^smoke=image_smoke_afk$/m, "the AFK smoke battery env rides the ensure call");
    assert.match(out, /^args=sandcastle:fixture-afk \.sandcastle\/Dockerfile\.afk \.sandcastle\/entrypoint\.sh \.sandcastle\/\.image-build-hash-afk \.sandcastle\/\.pi-state-afk 0$/m,
      "the non-skip arm hands image_ensure exactly the AFK freshness set");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("#528 afkslice_stage_extras copies SETUP_ISSUE_TRACKER.md from the stock slice when the repo lacks it", () => {
  const repo = mkdtempSync(join(tmpdir(), "afkslice-extras-"));
  try {
    mkdirSync(join(repo, "stock"), { recursive: true });
    mkdirSync(join(repo, ".sandcastle"), { recursive: true });
    writeFileSync(join(repo, "stock", "prompt.md"), "stock prompt\n");
    writeFileSync(join(repo, "stock", "SETUP_ISSUE_TRACKER.md"), "# set up the tracker\n");
    writeFileSync(join(repo, ".sandcastle", "prompt.md"), "repo prompt\n");
    const script = [
      "set -euo pipefail",
      `cd ${JSON.stringify(repo)}`,
      'die() { printf \'%s\\n\' "ERROR: $*" >&2; exit 9; }',
      'info() { :; }',
      'warn() { :; }',
      `source ${JSON.stringify(MODULE)}`,
      'afkslice_ensure_sandcastle_label() { :; }',
      'TRACKER=github-issues',
      'afkslice_stage_extras stock scratch',
      "",
    ].join("\n");
    const r = spawnSync("bash", ["-c", script], { encoding: "utf8", env: process.env });
    assert.equal(r.status, 0, `stage_extras must pass: ${r.stderr}`);
    assert.equal(readFileSync(join(repo, ".sandcastle", "SETUP_ISSUE_TRACKER.md"), "utf8"), "# set up the tracker\n",
      "the stock tracker setup sheet lands in the slice when the repo has none");
    assert.equal(readFileSync(join(repo, ".sandcastle", "prompt.md"), "utf8"), "repo prompt\n",
      "an existing repo prompt.md is never clobbered");
    assert.ok(!existsSync(join(repo, "scratch")), "the scratch arg is removed");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
