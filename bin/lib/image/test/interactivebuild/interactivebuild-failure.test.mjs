import assert from "node:assert/strict";

import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MODULE, IMAGE, EXPECTED_HASH, interactivebuildFixture, interactivebuildPhase, readIf } from "./interactivebuild-helpers.mjs";

test("a failing probe dies BEFORE image_hash_write / pi_state_write — the next run retries", () => {
  const repo = interactivebuildFixture();
  try {
    const r = interactivebuildPhase(repo, { env: { DOCKER_RUN_FAIL: "npm/node_modules" } });
    assert.equal(r.status, 9, "the harness die must be the exit (fail-closed)");
    assert.match(r.stderr, /Extension smoke test failed/);
    assert.match(r.stdout, /entrypoint wrapper present/);
    assert.match(r.stdout, /pi runs inside the image as your UID\./);
    assert.match(r.stdout, /pi config dir is writable by the runtime user\./);
    assert.ok(!r.stdout.includes("extensions verified"), "the failed probe must not report success");
    assert.ok(!r.stdout.includes("Egress note"), "the battery must die before the tail notes");
    assert.equal(readIf(join(repo, ".sandcastle", ".image-build-hash")), null, "NO hash write after a failed probe");
    assert.equal(readIf(join(repo, ".sandcastle", ".pi-state")), null, "NO pi-state write after a failed probe");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("the pi-list failure is a warning, not a die — and its temp file is cleaned up", () => {
  const repo = interactivebuildFixture();
  try {
    const r = interactivebuildPhase(repo, { env: { DOCKER_RUN_FAIL: "list" } });
    assert.equal(r.status, 0, `phase failed: ${r.stderr}`);
    assert.match(r.stderr, /pi list failed inside the image/);
    assert.equal(readIf(join(repo, ".sandcastle", ".image-build-hash")), EXPECTED_HASH + "\n", "the soft probe must not block the hash commit");
    const tmpFiles = [];
    const walk = (d) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        if (e.isDirectory()) walk(join(d, e.name));
        else tmpFiles.push(e.name);
      }
    };
    walk(join(repo, ".tmp"));
    assert.deepEqual(tmpFiles, [], "the pi-list scratch file must be removed on both branches");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("#528 smoke_stop_path tears down the probe and dies with the remedy when the stop probe fails", () => {
  const repo = mkdtempSync(join(tmpdir(), "ibuild-stopfail-"));
  try {
    const script = [
      "set -euo pipefail",
      `cd ${JSON.stringify(repo)}`,
      'die() { printf \'%s\\n\' "ERROR: $*" >&2; exit 9; }',
      'info() { printf \'==> %s\\n\' "$*"; }',
      'warn() { :; }',
      `source ${JSON.stringify(MODULE)}`,
      'docker() { return 1; }',
      `IMAGE=${JSON.stringify(IMAGE)}`,
      "smoke_stop_path",
      "",
    ].join("\n");
    const r = spawnSync("bash", ["-c", script], { encoding: "utf8", env: process.env });
    assert.equal(r.status, 9, `the die must carry exit 9, got ${r.status}: ${r.stderr}`);
    assert.match(r.stderr, /ERROR: Stop-path smoke test failed/, "the refusal names the failed stop-path probe");
    assert.match(r.stderr, /sandcastle-hold\.sh/, "the remedy points at the hold trap");
    assert.equal(r.stdout, "", "the success banner never prints");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
