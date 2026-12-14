import assert from "node:assert/strict";

import { test } from "node:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { interactivebuildFixture, interactivebuildPhase, dockerCalls } from "./interactivebuild-helpers.mjs";

function seedLoose(repo) {
  mkdirSync(join(repo, ".sandcastle", ".pi", "extensions"), { recursive: true });
  writeFileSync(join(repo, ".sandcastle", ".pi", "extensions", "ext.js"), "export default 1;\n");
}

function seedRepoOwned(repo) {
  const ext = join(repo, ".sandcastle", ".pi", "extensions");
  mkdirSync(join(ext, "subagent"), { recursive: true });
  for (const f of ["prompt-history.ts", "skill-tool.ts", "herdr-agent-state.ts", join("subagent", "index.ts")]) {
    writeFileSync(join(ext, f), "export default 1;\n");
  }
}

test("the in-image extension assertion covers exactly what the packaging dir baked — the repo-owned set (presence-filtered) and loose items", () => {
  const repo = interactivebuildFixture();
  try {
    seedLoose(repo);
    seedRepoOwned(repo);
    const r = interactivebuildPhase(repo);
    assert.equal(r.status, 0, `phase failed: ${r.stderr}`);
    const probe = dockerCalls(repo).find((l) => l.includes("npm/node_modules"));
    assert.ok(probe, "the extensions probe must run");
    assert.match(probe, /REPO_IMG_LIST=prompt-history\.ts subagent skill-tool\.ts herdr-agent-state\.ts /, "the repo-provisioned set is asserted in the image (#374): all four paths, presence-filtered exactly as scanned");
    assert.match(probe, /LOOSE_IMG_LIST=ext\.js /, "a packaged loose item is asserted in the image");
    assert.match(r.stdout, /extensions verified in image \(\d+ npm packages \+ 4 repo-owned extensions \+ 1 loose items/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("a loose extension absent from the packaging dir is not asserted — the scaffold warned-skipped it, so the image honestly lacks it", () => {
  const repo = interactivebuildFixture();
  try {
    seedRepoOwned(repo);
    const r = interactivebuildPhase(repo);
    assert.equal(r.status, 0, `phase failed: ${r.stderr}`);
    const probe = dockerCalls(repo).find((l) => l.includes("npm/node_modules"));
    assert.ok(probe, "the extensions probe must run");
    assert.ok(
      !probe.includes("LOOSE_IMG_LIST=ext.js"),
      "the absent item must not reach the probe's assertion list — LOOSE_EXTENSIONS are host-sourced (~/.pi/agent/extensions), so a throwaway-HOME e2e run or a fresh host has none, and demanding the full list in-image hard-fails provisioning right after the scaffold promised 'skipped'",
    );
    assert.match(probe, /LOOSE_IMG_LIST= /, "the env must reach the probe EMPTY — the loose loop no-ops instead of asserting an empty token");
    assert.match(r.stderr, /loose extensions not packaged/, "the end-state warn must name the degradation plainly, not only mid-scaffold");
    assert.match(r.stdout, /extensions verified in image \(\d+ npm packages \+ 4 repo-owned extensions \+ 0 loose items/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("a repo-owned extension absent from the packaging dir is not asserted — the scaffold warned-skipped it (#374: a missing installer source degrades, never dies)", () => {
  const repo = interactivebuildFixture();
  try {
    seedLoose(repo);
    const r = interactivebuildPhase(repo);
    assert.equal(r.status, 0, `phase failed: ${r.stderr}`);
    const probe = dockerCalls(repo).find((l) => l.includes("npm/node_modules"));
    assert.ok(probe, "the extensions probe must run");
    assert.ok(
      !probe.includes("REPO_IMG_LIST=prompt-history"),
      "the absent item must not reach the probe's assertion list — the repo-owned set comes from the installer checkout, so an installer checkout missing a source warns rather than dies (#374)",
    );
    assert.match(probe, /REPO_IMG_LIST= /, "the env must reach the probe EMPTY — the repo-owned loop no-ops instead of asserting an empty token");
    assert.match(r.stderr, /repo-owned extensions not packaged/, "the end-state warn must name the degradation plainly, not only mid-scaffold");
    assert.match(r.stdout, /extensions verified in image \(\d+ npm packages \+ 0 repo-owned extensions \+ 1 loose items/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
