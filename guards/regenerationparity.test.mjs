
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { buildFixture, deriveOwner, runAfkSlicePhase, stockInit } from "../harness/lib/regenfixture.mjs";
import { STOCK_CLI_SKIP } from "../harness/lib/stockcli.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const AFKSLICE = resolve(ROOT, "bin", "lib", "slice", "afkslice.sh");
const PROVIDERKEYS = resolve(ROOT, "bin", "lib", "providerkeys.sh");
const SC_CLI = resolve(ROOT, "node_modules", "@ai-hero", "sandcastle", "dist", "main.js");

const MODEL = "glm-5.3-flash";
const THINKING = "medium";
const TEMPLATE = "blank";
const TRACKER = "github-issues";
const IMAGE_AFK = "sandcastle:run-pi-in-colima-afk";

const MODELS_SRC = resolve(ROOT, "harness", "fixtures", "models.json");

test("#348: the guard's models source is hermetic — the installable fixture, never the tree's rendered artifact", () => {
  assert.equal(MODELS_SRC, resolve(ROOT, "harness", "fixtures", "models.json"),
    "MODELS_SRC must be the placeholder-keyed fixture unconditionally: on any provisioned tree the gitignored .sandcastle/models.json exists first, its keyless-sentinel apiKeys make pk_parse correctly derive no provider keys, the regeneration then emits no provider deletes, and the #270 guard convicts the tracked bytes of a hand edit that does not exist (#348 — CI cannot see this; the file is untracked)");
});


let cachedRegeneration = null;

function regenerateMain() {
  if (cachedRegeneration) return cachedRegeneration;

  assert.ok(existsSync(SC_CLI),
    "@ai-hero/sandcastle is not installed — run npm install (or npm ci) first; the guard drives the real stock CLI (#270)");
  assert.ok(existsSync(MODELS_SRC),
    "no models source — harness/fixtures/models.json is missing; the guard derives MODEL_REF/PK_REQUIRED_LIST from the installable fixture, never the tree's rendered artifact (#348)");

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

test("#717: the regeneration emits a non-empty main.mts that opens with its import block — the file itself is gitignored and re-rendered per host", { skip: STOCK_CLI_SKIP }, () => {
  const regenerated = regenerateMain();
  assert.match(regenerated.toString("utf8").split("\n")[0], /^import /, "the regenerated main.mts lost its import block — the stock template or the passes drifted");
});

test("#717: the per-host rendered entries are gitignored and not tracked", () => {
  const root = ROOT;
  for (const rel of [".sandcastle/main.mts", ".sandcastle/tui.mts"]) {
    assert.equal(spawnSync("git", ["check-ignore", "-q", rel], { cwd: root }).status, 0, `${rel} must be gitignored`);
    assert.equal(spawnSync("git", ["ls-files", "--", rel], { cwd: root, encoding: "utf8" }).stdout.trim(), "", `${rel} must not be tracked`);
  }
});
