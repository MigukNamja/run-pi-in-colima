import assert from "node:assert/strict";

import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CHANGE_FIXTURE, SNAPSHOT_FIXTURE, withReachabilityRepo, reachabilityStub, runMirror } from "./reachability-helpers.mjs";

test("#646: through the mirror the step is advisory and green — PASS reachability", () => {
  withReachabilityRepo((dir) => {
    const { stubPath, stubEnv } = reachabilityStub(dir, { RW_CHECK_JSON: CHANGE_FIXTURE, RW_RECOMPUTE_JSON: SNAPSHOT_FIXTURE });
    const r = runMirror(dir, ["--only", "reachability"], { REPOWISE_BIN: stubPath, VERIFY_BASE: "main", VERIFY_HEAD: "feature", ...stubEnv });
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /PASS reachability/);
    assert.match(r.out, /snapshot — no base comparison available, touched files only/);
  });
});

test("#646: without repowise the mirror skips the step loudly with the install line; --strict turns the skip into a refusal", () => {
  withReachabilityRepo((dir) => {
    const bin = mkdtempSync(join(tmpdir(), "reachability-path-"));
    for (const tool of ["git", "mktemp", "bash", "node"]) {
      const found = spawnSync("bash", ["-c", `command -v ${tool}`], { encoding: "utf8" }).stdout.trim();
      assert.ok(found, `the fixture needs ${tool} on the host`);
      symlinkSync(found, join(bin, tool));
    }
    const home = mkdtempSync(join(tmpdir(), "reachability-home-"));
    try {
      const r = runMirror(dir, ["--only", "reachability"], { PATH: `${bin}:/usr/bin:/bin`, HOME: home, VERIFY_BASE: "main", VERIFY_HEAD: "feature" });
      assert.equal(r.status, 0, `a missing tool must skip (exit 0), got:\n${r.out}`);
      assert.match(r.out, /SKIP reachability — install repowise: uv tool install repowise==[0-9]+\.[0-9]+\.[0-9]+ \(the arm64 parser\.h \+ CPATH recipe is in docs\/architecture\/gates\.md\)/);
      assert.match(r.out, /skipped: reachability/);
      const strict = runMirror(dir, ["--only", "reachability", "--strict"], { PATH: `${bin}:/usr/bin:/bin`, HOME: home, VERIFY_BASE: "main", VERIFY_HEAD: "feature" });
      assert.equal(strict.status, 1, "under --strict a skipped step must fail the run");
      assert.match(strict.out, /FAIL reachability — the step cannot run here: install repowise/);
      assert.match(strict.out, /0 passed, 1 failed, 0 skipped/);
    } finally {
      rmSync(bin, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  });
});
