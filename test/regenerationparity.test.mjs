
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { committedBytes } from "./lib/committedbytes.mjs";
import { buildFixture, deriveOwner, runAfkSlicePhase, stockInit } from "./lib/regenfixture.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const AFKSLICE = resolve(ROOT, "bin", "lib", "afkslice.sh");
const PROVIDERKEYS = resolve(ROOT, "bin", "lib", "providerkeys.sh");
const SC_CLI = resolve(ROOT, "node_modules", "@ai-hero", "sandcastle", "dist", "main.js");
const TRACKED_MAIN = resolve(ROOT, ".sandcastle", "main.mts");

const MODEL = "glm-5.3-flash";
const THINKING = "medium";
const TEMPLATE = "blank";
const TRACKER = "github-issues";
const IMAGE_AFK = "sandcastle:run-pi-in-colima-afk";

const MODELS_SRC = resolve(ROOT, "test", "fixtures", "models.json");

test("#348: the guard's models source is hermetic — the installable fixture, never the tree's rendered artifact", () => {
  assert.equal(MODELS_SRC, resolve(ROOT, "test", "fixtures", "models.json"),
    "MODELS_SRC must be the placeholder-keyed fixture unconditionally: on any provisioned tree the gitignored .sandcastle/models.json exists first, its keyless-sentinel apiKeys make pk_parse correctly derive no provider keys, the regeneration then emits no provider deletes, and the #270 guard convicts the tracked bytes of a hand edit that does not exist (#348 — CI cannot see this; the file is untracked)");
});

function firstDiffLine(tracked, regenerated) {
  const a = tracked.toString("utf8").split("\n");
  const b = regenerated.toString("utf8").split("\n");
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i] !== b[i]) {
      return `first difference at line ${i + 1}:\n  tracked:     ${JSON.stringify(a[i] ?? "<absent>")}\n  regenerated: ${JSON.stringify(b[i] ?? "<absent>")}`;
    }
  }
  return "no line-level difference (length or encoding only)";
}

let cachedRegeneration = null;

function regenerateMain() {
  if (cachedRegeneration) return cachedRegeneration;

  assert.ok(existsSync(TRACKED_MAIN),
    ".sandcastle/main.mts is missing from the checkout — it is a tracked scaffold artifact; restore it (git checkout -- .sandcastle/main.mts)");
  assert.ok(existsSync(SC_CLI),
    "@ai-hero/sandcastle is not installed — run npm install (or npm ci) first; the guard drives the real stock CLI (#270)");
  assert.ok(existsSync(MODELS_SRC),
    "no models source — test/fixtures/models.json is missing; the guard derives MODEL_REF/PK_REQUIRED_LIST from the installable fixture, never the tree's rendered artifact (#348)");

  const dir = mkdtempSync(join(tmpdir(), "regenparity-"));
  try {
    const fixture = buildFixture(dir);
    const initSc = stockInit({ initDir: fixture.initDir, scCli: SC_CLI, template: TEMPLATE, tracker: TRACKER, model: MODEL, env: fixture.env });

    const owner = deriveOwner({ providerKeys: PROVIDERKEYS, modelsSrc: MODELS_SRC, model: MODEL });
    runAfkSlicePhase({
      repo: fixture.repo, initSc, initDir: fixture.initDir, slicePath: AFKSLICE, scriptDir: resolve(ROOT, "bin"),
      model: MODEL, thinking: THINKING, imageAfk: IMAGE_AFK, tracker: TRACKER, env: fixture.env,
      modelRef: owner.modelRef, keys: owner.keys,
    });

    const regenerated = readFileSync(join(fixture.repo, ".sandcastle", "main.mts"));
    assert.ok(regenerated.length > 0, "the regenerated main.mts is empty — the phase produced nothing");
    cachedRegeneration = regenerated;
    return cachedRegeneration;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("#270: the guard — the tracked .sandcastle/main.mts is byte-identical to its regeneration (#260/#269)", () => {
  const tracked = committedBytes(ROOT, ".sandcastle/main.mts");
  const regenerated = regenerateMain();
  assert.ok(regenerated.equals(tracked), [
    "the tracked .sandcastle/main.mts diverged from its regeneration output —",
    "it carries a hand edit the stock-init + parameterize + #260-wiring path never emits (a2dd00c's class).",
    firstDiffLine(tracked, regenerated),
    "Make the change in the passes (bin/lib/afkslicelib/wiring.sh's wiring program or bin/lib/parameterize.awk),",
    "or re-run bin/init-repo.sh and commit ITS output — hand edits do not survive regeneration.",
  ].join("\n"));
});

test("#270: the comparison bites — a #260-class one-line insert into the tracked bytes fails it", () => {
  const trackedLines = committedBytes(ROOT, ".sandcastle/main.mts").toString("utf8").split("\n");
  assert.match(trackedLines[0], /^import /,
    "the tracked main.mts lost its import block — the perturbation below no longer models the a2dd00c shape");
  const perturbed = Buffer.from([
    trackedLines[0],
    "// hand-inserted drift the regeneration path never emits (the a2dd00c shape)",
    ...trackedLines.slice(1),
  ].join("\n"), "utf8");
  assert.ok(!perturbed.equals(regenerateMain()),
    "a one-line hand insert byte-equalled the regeneration output — the guard's comparison cannot detect #260-class drift");
});
