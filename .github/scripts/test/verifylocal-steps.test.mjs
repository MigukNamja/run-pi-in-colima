/**
 * Seam: .github/scripts/test/verifylocal-steps.test.mjs — one contract per mirror step: the assertions
 * floor passes a block that asserts and refuses one that asserts nothing (#648), the
 * workflows step's flags fit the pinned actionlint 1.7.7 (#470), and a VERIFY_LOG whose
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

test("#470: the workflows step passes flags the pinned actionlint 1.7.7 accepts", () => {
  const home = mkdtempSync(join(tmpdir(), "verifylocal-home-"));
  const bin = join(home, ".local", "bin");
  mkdirSync(bin, { recursive: true });
  const argsFile = join(home, "args.txt");
  writeFileSync(
    join(bin, "actionlint"),
    `#!/bin/sh\nprintf '%s\\n' "$@" > ${JSON.stringify(argsFile)}\nexit 0\n`,
    { mode: 0o755 },
  );
  try {
    const r = run(["--only", "workflows"], { env: { PATH: "/usr/bin:/bin", HOME: home } });
    assert.equal(r.status, 0, `the workflows step must run, got:\n${r.out}`);
    const args = readFileSync(argsFile, "utf8").trim().split("\n");
    assert.ok(!args.some((a) => a.startsWith("-color=never")), `pinned actionlint 1.7.7 reads -color as a boolean: ${args.join(" ")}`);
    assert.ok(args.includes("-color=false"), `-color=false is the form 1.7.7 parses: ${args.join(" ")}`);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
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

