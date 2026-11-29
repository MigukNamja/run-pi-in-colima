/**
 * Seam: .github/scripts/test/verifylocal-steps.test.mjs — one contract per mirror step: the assertions
 * floor passes a block that asserts and refuses one that asserts nothing (#648), the
 * a VERIFY_LOG whose
 * directory does not exist is created (#594).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run, withTempRepo } from "./verifylocal-helpers.mjs";

test("#648: the assertions step passes a block that asserts and refuses a block that asserts nothing", () => {
  withTempRepo((dir, g, script) => {
    g("checkout", "-q", "-b", "feature");
    const covered = 'import { test } from "node:test";\nimport assert from "node:assert/strict";\ntest("a covered block", () => {\n  assert.equal(1, 1);\n});\n';
    writeFileSync(join(dir, "clean.test.mjs"), covered);
    g("add", "-A");
    g("commit", "-q", "-m", "a covered block");
    const clean = run(["--only", "assertions"], { cwd: dir, script, env: { VERIFY_BASE: "main" } });
    assert.equal(clean.status, 0, `a block that asserts must pass, got:\n${clean.out}`);
    assert.match(clean.stdout, /PASS assertions/);
    writeFileSync(join(dir, "clean.test.mjs"), `${covered}test("asserts nothing", () => {\n  const x = 1;\n});\n`);
    g("add", "-A");
    g("commit", "-q", "-m", "a block that asserts nothing");
    const red = run(["--only", "assertions"], { cwd: dir, script, env: { VERIFY_BASE: "main" } });
    assert.equal(red.status, 1, `the assertion floor's refusal must fail the run, got:\n${red.out}`);
    assert.match(red.stdout, /FAIL assertions/);
    assert.match(red.stdout, /clean\.test\.mjs:6/);
    assert.match(red.stdout, /asserts nothing/);
    assert.ok(!/PASS assertions/.test(red.stdout), "a refusing step must never be reported as passing");
  });
});

test("#594: a VERIFY_LOG whose directory does not exist is created — a step's sidecar log never fails the run", () => {
  withTempRepo((dir, g, script) => {
    writeFileSync(
      join(dir, "package.json"),
      `${JSON.stringify({ name: "fixture", version: "0.0.0", scripts: { complexity: "node -e \"console.log('# pass 1'); console.log('# fail 0'); console.log('# duration_ms 1')\"" } }, null, 2)}\n`,
    );
    g("add", "-A");
    g("commit", "-q", "-m", "a complexity script");
    g("checkout", "-q", "-b", "feature");
    writeFileSync(join(dir, "app.mjs"), "export const BASE = 1;\nexport const NEXT = 2;\n");
    g("add", "-A");
    g("commit", "-q", "-m", "touch the app");
    const log = join(dir, "absent", "deeper", "verify-local.log");
    const r = run(["--only", "complexity"], { cwd: dir, script, env: { VERIFY_BASE: "main", VERIFY_LOG: log } });
    assert.equal(r.status, 0, `a log path outside the tree must not fail the step, got:\n${r.out}`);
    assert.match(r.stdout, /PASS complexity/);
    assert.doesNotMatch(r.out, /No such file or directory/);
    assert.match(readFileSync(`${log}.complexity`, "utf8"), /# pass 1/, "the step's sidecar log lands where VERIFY_LOG points");
  });
});

