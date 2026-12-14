/**
 * Seam: .github/scripts/test/verifylocal-orchestration.test.mjs — the mirror's orchestrator semantics: a
 * clean change is green and the orchestrator invents no failure, a refusing step turns
 * the run red with its exit code intact, a missing tool skips loudly, and --strict turns
 * that skip into a FAILED step while leaving a runnable step green (#413, #416).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { run, withTempRepo } from "./verifylocal-helpers.mjs";

test("#413: a clean change leaves the run green — the orchestrator invents no failure", () => {
  withTempRepo((dir, g) => {
    g(["checkout", "-q", "-b", "feature"]);
    writeFileSync(join(dir, "app.mjs"), "export const BASE = 1;\nexport const NEXT = 2;\n");
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "a clean change"]);
    const r = run(["--only", "comments"], { cwd: dir, script: join(dir, ".github", "scripts", "verify-local.sh"), env: { VERIFY_BASE: "main" } });
    assert.equal(r.status, 0, `a comment-free change must pass, got:\n${r.out}`);
    assert.match(r.stdout, /PASS comments/);
    assert.match(r.stdout, /1 passed, 0 failed, 0 skipped/);
  });
});

test("#413: a refusing step turns the run red — the exit code survives the orchestrator", () => {
  withTempRepo((dir, g) => {
    g(["checkout", "-q", "-b", "feature"]);
    writeFileSync(join(dir, "app.mjs"), "export const BASE = 1;\n// banned comment\n");
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "a comment"]);
    const r = run(["--only", "comments"], { cwd: dir, script: join(dir, ".github", "scripts", "verify-local.sh"), env: { VERIFY_BASE: "main" } });
    assert.equal(r.status, 1, `the comment gate's refusal must fail the run, got:\n${r.out}`);
    assert.match(r.stdout, /FAIL comments/);
    assert.match(r.stdout, /1 passed, 0 failed, 1 failed|0 passed, 1 failed, 0 skipped/);
    assert.ok(!/PASS comments/.test(r.stdout), "a refusing step must never be reported as passing");
  });
});

test("#413: a missing tool skips loudly with its install line and does not fail the run", () => {
  const home = mkdtempSync(join(tmpdir(), "verifylocal-home-"));
  const bin = mkdtempSync(join(tmpdir(), "verifylocal-bin-"));
  try {
    for (const tool of ["git", "mktemp", "dirname"]) {
      const found = spawnSync("bash", ["-c", `command -v ${tool}`], { encoding: "utf8" }).stdout.trim();
      if (found) symlinkSync(found, join(bin, tool));
    }
    const r = run(["--only", "secrets"], { env: { PATH: bin, HOME: home } });
    assert.equal(r.status, 0, `a missing gitleaks must not fail the run, got:\n${r.out}`);
    assert.match(r.stdout, /SKIP secrets — install gitleaks/);
    assert.match(r.stdout, /0 passed, 0 failed, 1 skipped/);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(bin, { recursive: true, force: true });
  }
});

test("#416: --strict turns a missing tool into a FAILED step — the pre-push gate never skips", () => {
  const home = mkdtempSync(join(tmpdir(), "verifylocal-home-"));
  const bin = mkdtempSync(join(tmpdir(), "verifylocal-bin-"));
  try {
    for (const tool of ["git", "mktemp", "dirname"]) {
      const found = spawnSync("bash", ["-c", `command -v ${tool}`], { encoding: "utf8" }).stdout.trim();
      if (found) symlinkSync(found, join(bin, tool));
    }
    const r = run(["--only", "secrets", "--strict"], { env: { PATH: bin, HOME: home } });
    assert.equal(r.status, 1, `strict must refuse an unverifiable step, got:\n${r.out}`);
    assert.match(r.out, /FAIL secrets — the step cannot run here: install gitleaks/);
    assert.ok(!/SKIP secrets/.test(r.out), "strict never reports the step as skipped");
    assert.match(r.out, /0 passed, 1 failed, 0 skipped/);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(bin, { recursive: true, force: true });
  }
});

test("#416: --strict leaves a runnable passing step green, and never invents a failure", () => {
  withTempRepo((dir, g) => {
    g(["checkout", "-q", "-b", "feature"]);
    writeFileSync(join(dir, "app.mjs"), "export const BASE = 1;\nexport const NEXT = 2;\n");
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "a clean change"]);
    const r = run(["--only", "comments", "--strict"], { cwd: dir, script: join(dir, ".github", "scripts", "verify-local.sh"), env: { VERIFY_BASE: "main" } });
    assert.equal(r.status, 0, `a comment-free change must pass under strict too, got:\n${r.out}`);
    assert.match(r.stdout, /PASS comments/);
    assert.match(r.stdout, /1 passed, 0 failed, 0 skipped/);
  });
});

for (const step of ["health", "reachability"]) {
  test(`#881: --only ${step} --strict exits 1 with repowise absent — the interactive handoff never skips`, () => {
    const home = mkdtempSync(join(tmpdir(), "verifylocal-home-"));
    const bin = mkdtempSync(join(tmpdir(), "verifylocal-bin-"));
    try {
      for (const tool of ["git", "mktemp", "dirname"]) {
        const found = spawnSync("bash", ["-c", `command -v ${tool}`], { encoding: "utf8" }).stdout.trim();
        if (found) symlinkSync(found, join(bin, tool));
      }
      const r = run(["--only", step, "--strict"], { env: { PATH: bin, HOME: home } });
      assert.equal(r.status, 1, `strict must refuse ${step} without repowise, got:\n${r.out}`);
      assert.match(r.out, new RegExp(`FAIL ${step} — the step cannot run here: install repowise`));
      assert.match(r.out, /0 passed, 1 failed, 0 skipped/);
      assert.ok(!new RegExp(`SKIP ${step}`).test(r.out), "strict never reports the step as skipped");
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(bin, { recursive: true, force: true });
    }
  });
}

test("#1689: a registry row with no routing arm fails the run and is named, never PASS", () => {
  withTempRepo((dir, g, script) => {
    const registry = join(dir, ".github", "scripts", "verifylocallib", "steps.tsv");
    const src = readFileSync(registry, "utf8");
    const edited = `${src}bogusstep\tmirror\tstep_bogusstep\tinstall the missing tool\n`;
    assert.notEqual(edited, src, "the registry must carry the extra row in the copy");
    writeFileSync(registry, edited);
    for (const extra of [[], ["--strict"]]) {
      const r = run(["--only", "bogusstep", ...extra], { cwd: dir, script });
      assert.notEqual(r.status, 0, `an unrouted step must not exit 0, got:\n${r.out}`);
      assert.match(r.out, /bogusstep has no routing arm/);
      assert.ok(!/PASS bogusstep/.test(r.out), "an unrouted step must never be reported as passing");
    }
  });
});
