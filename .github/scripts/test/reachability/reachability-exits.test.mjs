import assert from "node:assert/strict";

import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { GATE, CHANGE_FIXTURE, withReachabilityRepo, reachabilityStub, runGate } from "./reachability-helpers.mjs";

test("#646: an unreadable working-tree analysis fails closed — exit 1", () => {
  withReachabilityRepo((dir) => {
    const { stubPath, stubEnv } = reachabilityStub(dir, { RW_CHECK_JSON: CHANGE_FIXTURE, RW_RECOMPUTE_JSON: "garbage" });
    const r = runGate(dir, "main", stubPath, stubEnv);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /FAIL — the working-tree analysis's JSON could not be read/);
  });
});

test("#646: a failing working-tree analysis fails closed — exit 1", () => {
  withReachabilityRepo((dir) => {
    const { stubPath, stubEnv } = reachabilityStub(dir, { RW_CHECK_JSON: CHANGE_FIXTURE, RW_RECOMPUTE_RC: "1" });
    const r = runGate(dir, "main", stubPath, stubEnv);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /FAIL — the working-tree analysis exited 1/);
  });
});

test("#646: a git failure on the base fails closed — exit 1", () => {
  withReachabilityRepo((dir) => {
    const { stubPath } = reachabilityStub(dir);
    const r = runGate(dir, "no-such-base", stubPath);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /FAIL — cannot read the diff against no-such-base/);
  });
});

test("#646: usage without --repowise is exit 2", () => {
  const r = spawnSync(process.execPath, [GATE, "--base", "main"], { encoding: "utf8" });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /usage/);
});
