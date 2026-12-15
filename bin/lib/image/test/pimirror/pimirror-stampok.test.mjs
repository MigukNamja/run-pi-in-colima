import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dockerfile, makeDf, runPimirrorScript } from "./pimirror-helpers.mjs";

test("stamp_append is idempotent and stamp_ok matches / refuses / fails on a missing stamp", () => {
  const dir = mkdtempSync(join(tmpdir(), "pimirror-"));
  try {
    const df = makeDf(dir, "Dockerfile", dockerfile('"pi-web-access@0.44.0" '));
    const sha = "a".repeat(64);
    let r = runPimirrorScript(`pimirror_stamp_append ${JSON.stringify(df)} Dockerfile.tpl ${sha}`);
    assert.equal(r.status, 0, r.stderr);
    const one = readFileSync(df, "utf8").match(/# render stamp: tpl Dockerfile\.tpl sha256:a{64}/g);
    assert.equal(one?.length, 1, "exactly one stamp line after append");
    r = runPimirrorScript(`pimirror_stamp_append ${JSON.stringify(df)} Dockerfile.tpl ${sha}`);
    assert.equal(r.status, 0, r.stderr);
    const two = readFileSync(df, "utf8").match(/# render stamp:/g);
    assert.equal(two?.length, 1, "re-append strips before writing — never two stamp lines");
    r = runPimirrorScript(`pimirror_stamp_ok ${JSON.stringify(df)} ${sha}`);
    assert.equal(r.status, 0, r.stderr);
    r = runPimirrorScript(`pimirror_stamp_ok ${JSON.stringify(df)} ${"b".repeat(64)}`);
    assert.equal(r.status, 1, "a stale stamp must refuse (rc 1)");
    assert.match(r.stderr, /rendered from an older template.*bin\/init-repo\.sh/);
    const bare = makeDf(dir, "Bare", dockerfile('"pi-web-access@0.44.0" '));
    r = runPimirrorScript(`pimirror_stamp_ok ${JSON.stringify(bare)} ${sha}`);
    assert.equal(r.status, 1, "a missing stamp (pre-stamp installer render) must refuse");
    assert.match(r.stderr, /stamp: none/);
    r = runPimirrorScript(`pimirror_stamp_ok ${JSON.stringify(join(dir, "absent"))} ${sha}`);
    assert.equal(r.status, 1, "a missing file must refuse, not crash");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
