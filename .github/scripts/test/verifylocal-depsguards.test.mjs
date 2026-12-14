/**
 * Seam: .github/scripts/test/verifylocal-depsguards.test.mjs — the deps step's failure modes: a failing
 * hint is a loud skip with its anchored install line (FAIL deps under --strict), a
 * wedged hint dies at VERIFY_DEPS_TIMEOUT_SECS, a malformed, hintless, or absent
 * manifest declares nothing, and a missing node skips loudly (#573).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { run, withTempRepo } from "./verifylocal-helpers.mjs";

test("#573: a hint that fails is a loud skip with the anchored install line, and FAIL deps under --strict", () => {
  withTempRepo((dir, g, script) => {
    writeFileSync(
      join(dir, "domains.json"),
      JSON.stringify({
        version: 1,
        domains: [
          {
            name: "app",
            paths: ["app.mjs"],
            suite: [],
            contracts: [],
            requires: [{ path: "vendor/tool/node_modules", hint: "sh -c 'echo the-hint-broke >&2; exit 3'" }],
          },
        ],
      }),
    );
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "declare a broken dependency"]);
    const lax = run(["--only", "deps"], { cwd: dir, script, env: { VERIFY_BASE: "main" } });
    assert.equal(lax.status, 0, `a failed hint must skip loudly, not fail a human's run:\n${lax.out}`);
    assert.match(lax.stdout, /the-hint-broke/, "the hint's own output is the evidence");
    assert.match(lax.stdout, /SKIP deps — install sh -c 'echo the-hint-broke >&2; exit 3'/);
    assert.match(lax.stdout, /0 passed, 0 failed, 1 skipped/);
    const strict = run(["--only", "deps", "--strict"], { cwd: dir, script, env: { VERIFY_BASE: "main" } });
    assert.equal(strict.status, 1, "strict must refuse an unprovisionable tree");
    assert.match(strict.out, /FAIL deps — the step cannot run here: install sh -c 'echo the-hint-broke >&2; exit 3'/);
    assert.ok(!/SKIP deps/.test(strict.out), "strict never reports the step as skipped");
    assert.match(strict.out, /0 passed, 1 failed, 0 skipped/);
  });
});

test("#573: a hint is bounded by VERIFY_DEPS_TIMEOUT_SECS — a wedged install is killed and the step skips loudly", () => {
  withTempRepo((dir, g, script) => {
    writeFileSync(
      join(dir, "domains.json"),
      JSON.stringify({
        version: 1,
        domains: [
          {
            name: "app",
            paths: ["app.mjs"],
            suite: [],
            contracts: [],
            requires: [{ path: "vendor/tool/node_modules", hint: "sleep 30" }],
          },
        ],
      }),
    );
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "declare a wedged dependency"]);
    const r = run(["--only", "deps"], { cwd: dir, script, env: { VERIFY_BASE: "main", VERIFY_DEPS_TIMEOUT_SECS: "1" } });
    assert.equal(r.status, 0, `a killed hint must skip loudly, got:\n${r.out}`);
    assert.match(r.stdout, /provisioning vendor\/tool\/node_modules — exceeded 1s — killed/);
    assert.match(r.stdout, /SKIP deps — install sleep 30/);
  });
});

test("#573: a malformed, hintless, or absent domains.json declares nothing — the deps step passes", () => {
  withTempRepo((dir, g, script) => {
    const bare = run(["--only", "deps"], { cwd: dir, script, env: { VERIFY_BASE: "main" } });
    assert.equal(bare.status, 0, bare.out);
    assert.match(bare.stdout, /PASS deps/);
    writeFileSync(join(dir, "domains.json"), "{ not json at all");
    const malformed = run(["--only", "deps"], { cwd: dir, script, env: { VERIFY_BASE: "main" } });
    assert.equal(malformed.status, 0, `a malformed manifest must not throw out of the deps step:\n${malformed.out}`);
    assert.match(malformed.stdout, /PASS deps/);
    writeFileSync(join(dir, "domains.json"), JSON.stringify({ version: 1, domains: [{ name: "app", paths: ["app.mjs"], suite: [], contracts: [], requires: [{ path: "vendor/tool/node_modules", hint: "" }, {}] }] }));
    const hintless = run(["--only", "deps"], { cwd: dir, script, env: { VERIFY_BASE: "main" } });
    assert.equal(hintless.status, 0, hintless.out);
    assert.match(hintless.stdout, /PASS deps/);
  });
});

test("#573: a missing node skips the deps step loudly with its install line", () => {
  const home = mkdtempSync(join(tmpdir(), "verifylocal-home-"));
  const bin = mkdtempSync(join(tmpdir(), "verifylocal-bin-"));
  try {
    for (const tool of ["git", "mktemp", "dirname"]) {
      const found = spawnSync("bash", ["-c", `command -v ${tool}`], { encoding: "utf8" }).stdout.trim();
      if (found) symlinkSync(found, join(bin, tool));
    }
    const r = run(["--only", "deps"], { env: { PATH: bin, HOME: home } });
    assert.equal(r.status, 0, `a missing node must not fail the run, got:\n${r.out}`);
    assert.match(r.stdout, /SKIP deps — install node /);
    assert.match(r.stdout, /0 passed, 0 failed, 1 skipped/);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(bin, { recursive: true, force: true });
  }
});

