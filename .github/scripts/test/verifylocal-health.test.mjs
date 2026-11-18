/**
 * Seam: .github/scripts/test/verifylocal-health.test.mjs — the health step's repowise boundary: VERIFY_HEAD
 * selects the rev the step judges over the merge-base, a red verdict refuses the run, a
 * missing repowise skips loudly on any host, and a set-but-missing REPOWISE_BIN is
 * authoritative (#525, #536). Since #682 the step is two invocations: the ratchet
 * (worsened at high) first, then the touched-file floor (introduced at medium).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run, withTempRepo, withFakeRepowise, minimalPathDir } from "./verifylocal-helpers.mjs";

test("#525, #682: VERIFY_HEAD selects the head rev the health step judges — the AFK boundary pins the staging branch over the merge-base", () => {
  withFakeRepowise((dir, args, runHealth) => {
    const r = runHealth({ VERIFY_HEAD: "feature" });
    assert.equal(r.status, 0, `a green fake repowise must pass the health step, got:\n${r.out}`);
    assert.match(r.stdout, /PASS health/);
    const argv = args();
    assert.equal(argv.length, 14, `one step, two invocations in order — ratchet first, floor second (#682), got:\n${argv.join(" ")}`);
    assert.deepEqual(argv.slice(0, 7), ["health", "check", "main...feature", "--fail-on", "worsened", "--fail-at", "high"]);
    assert.match(argv.slice(7).join(" "), /^health check [0-9a-f]{40}\.\.[0-9a-f]{40} --fail-on introduced --fail-at medium$/, "the floor judges the materialized touched set as a commit range over an empty commit");
  });
});

test("#525, #682: without VERIFY_HEAD the health step judges the working HEAD — the workflow and pre-existing behavior are unchanged", () => {
  withFakeRepowise((dir, args, runHealth) => {
    const r = runHealth();
    assert.equal(r.status, 0, `got:\n${r.out}`);
    const argv = args();
    assert.equal(argv.length, 14, `got:\n${argv.join(" ")}`);
    assert.deepEqual(argv.slice(0, 7), ["health", "check", "main...HEAD", "--fail-on", "worsened", "--fail-at", "high"]);
    assert.match(argv.slice(7).join(" "), /^health check [0-9a-f]{40}\.\.[0-9a-f]{40} --fail-on introduced --fail-at medium$/);
  });
});

test("#525: a red health verdict refuses the run — the boundary's fail-closed path", () => {
  withFakeRepowise(
    (dir, args, runHealth) => {
      const r = runHealth({ VERIFY_HEAD: "feature" });
      assert.equal(r.status, 1, `a red repowise must fail the step, got:\n${r.out}`);
      assert.match(r.out, /FAIL health/);
      assert.match(r.out, /0 passed, 1 failed, 0 skipped/);
    },
    1,
  );
});

test("#525, #536: a missing repowise skips the health step loudly with its install line — missing means missing on any host", () => {
  withTempRepo((dir, g, script) => {
    const home = mkdtempSync(join(tmpdir(), "verifylocal-emptyhome-"));
    const scratch = minimalPathDir();
    try {
      const r = run(["--only", "health"], {
        cwd: dir,
        script,
        env: { PATH: scratch, HOME: home, VERIFY_BASE: "main", VERIFY_HEAD: "feature" },
      });
      assert.equal(r.status, 0, `a missing tool must skip (exit 0), got:\n${r.out}`);
      assert.match(r.out, /SKIP health — install repowise: uv tool install repowise==[0-9]+\.[0-9]+\.[0-9]+ \(the arm64 parser\.h \+ CPATH recipe is in docs\/architecture\/gates\.md\)/);
      assert.match(r.out, /skipped: health/);
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});

test("#536: a set-but-missing REPOWISE_BIN is authoritative — the search is never consulted and no repowise runs", () => {
  withFakeRepowise((dir, args, runHealth, bin) => {
    const missing = join(dir, "no-such-repowise");
    const r = runHealth({ REPOWISE_BIN: missing, VERIFY_HEAD: "feature" });
    assert.equal(r.status, 0, `a broken override must skip (exit 0), got:\n${r.out}`);
    assert.match(r.out, /SKIP health — install repowise/);
    assert.deepEqual(args(), [], "the fake on PATH must never run once REPOWISE_BIN is set");
    const strict = run(["--only", "health", "--strict"], {
      cwd: dir,
      env: { PATH: `${bin}:/usr/bin:/bin`, REPOWISE_BIN: missing, VERIFY_BASE: "main", VERIFY_HEAD: "feature" },
    });
    assert.equal(strict.status, 1, `strict must fail a step whose tool is genuinely absent, got:\n${strict.out}`);
    assert.match(strict.out, /FAIL health — the step cannot run here: install repowise/);
    assert.match(strict.out, /0 passed, 1 failed, 0 skipped/);
  });
});

