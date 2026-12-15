import assert from "node:assert/strict";

import { test } from "node:test";
import { rmSync } from "node:fs";
import { join } from "node:path";

import { IMAGE, EXPECTED_HASH, EXPECTED_MANIFEST, interactivebuildFixture, interactivebuildPhase, dockerCalls, npxCalls, readIf, seedHash, seedState } from "./interactivebuild-helpers.mjs";

test("SKIP_BUILD never invokes docker or builds — and commits no hash/state", () => {
  const repo = interactivebuildFixture();
  try {
    const r = interactivebuildPhase(repo, { globals: { skipBuild: 1 } });
    assert.equal(r.status, 0, `phase failed: ${r.stderr}`);
    assert.deepEqual(dockerCalls(repo), [], "--skip-build must not invoke docker at all");
    assert.deepEqual(npxCalls(repo), [], "--skip-build must not build");
    assert.match(r.stdout, /--skip-build: skipping the interactive image build/);
    assert.match(r.stdout, /npx @ai-hero\/sandcastle docker build-image/);
    assert.equal(readIf(join(repo, ".sandcastle", ".image-build-hash")), null, "no hash write under --skip-build");
    assert.equal(readIf(join(repo, ".sandcastle", ".pi-state")), null, "no pi-state write under --skip-build");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("matching hash + fresh pi-state skips the build and every probe (exactly one inspect)", () => {
  const repo = interactivebuildFixture();
  try {
    seedHash(repo, EXPECTED_HASH + "\n");
    seedState(repo, EXPECTED_MANIFEST + "\n");
    const r = interactivebuildPhase(repo);
    assert.equal(r.status, 0, `phase failed: ${r.stderr}`);
    assert.deepEqual(dockerCalls(repo), [`docker image inspect ${IMAGE}`], "only the freshness inspect may run");
    assert.deepEqual(npxCalls(repo), [], "a fresh image must not rebuild");
    assert.match(r.stdout, /is up to date — skipping build\./);
    assert.match(r.stdout, /Force a rebuild: rm/);
    assert.equal(readIf(join(repo, ".sandcastle", ".image-build-hash")), EXPECTED_HASH + "\n", "hash untouched");
    assert.equal(readIf(join(repo, ".sandcastle", ".pi-state")), EXPECTED_MANIFEST + "\n", "pi-state untouched");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
