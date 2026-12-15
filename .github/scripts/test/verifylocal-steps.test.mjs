/**
 * Seam: .github/scripts/test/verifylocal-steps.test.mjs — one contract per mirror step: the assertions
 * floor passes a block that asserts and refuses one that asserts nothing (#648), the padding step
 * reaches a verdict instead of a missing module (#2036), and a VERIFY_LOG whose
 * directory does not exist is created (#594).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT, run, withTempRepo } from "./verifylocal-helpers.mjs";

test("#648: the assertions step passes a block that asserts and refuses a block that asserts nothing", () => {
  withTempRepo((dir, g, script) => {
    g(["checkout", "-q", "-b", "feature"]);
    const covered = 'import { test } from "node:test";\nimport assert from "node:assert/strict";\ntest("a covered block", () => {\n  assert.equal(1, 1);\n});\n';
    writeFileSync(join(dir, "clean.test.mjs"), covered);
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "a covered block"]);
    const clean = run(["--only", "assertions"], { cwd: dir, script, env: { VERIFY_BASE: "main" } });
    assert.equal(clean.status, 0, `a block that asserts must pass, got:\n${clean.out}`);
    assert.match(clean.stdout, /PASS assertions/);
    writeFileSync(join(dir, "clean.test.mjs"), `${covered}test("asserts nothing", () => {\n  const x = 1;\n});\n`);
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "a block that asserts nothing"]);
    const red = run(["--only", "assertions"], { cwd: dir, script, env: { VERIFY_BASE: "main" } });
    assert.equal(red.status, 1, `the assertion floor's refusal must fail the run, got:\n${red.out}`);
    assert.match(red.stdout, /FAIL assertions/);
    assert.match(red.stdout, /clean\.test\.mjs:6/);
    assert.match(red.stdout, /asserts nothing/);
    assert.ok(!/PASS assertions/.test(red.stdout), "a refusing step must never be reported as passing");
  });
});

test("#2036: the padding step reaches a verdict on a fixture that carries the gate it runs", () => {
  withTempRepo((dir, g, script) => {
    const env = { VERIFY_BASE: "main" };
    g(["checkout", "-q", "-b", "padded"]);
    writeFileSync(join(dir, "padded.mjs"), 'console.log("x");\nconsole.assert(true, "always");\n');
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "a condition that cannot be false"]);
    const red = run(["--only", "padding"], { cwd: dir, script, env });
    assert.doesNotMatch(red.out, /Cannot find module|MODULE_NOT_FOUND/, `the fixture must carry the padding gate, not fail to load it:\n${red.out}`);
    assert.match(red.stdout, /padded\.mjs:/, `the verdict must name the finding's file, not merely fail:\n${red.out}`);
    assert.equal(red.status, 1, `a condition that cannot be false must refuse the run, got:\n${red.out}`);
    assert.match(red.stdout, /FAIL padding/);
    assert.ok(!/PASS padding/.test(red.stdout), "a refusing step must never be reported as passing");
    writeFileSync(join(dir, "padded.mjs"), 'console.log("x");\nconsole.assert(a > 0, "positive");\n');
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "a condition that can be false"]);
    const clean = run(["--only", "padding"], { cwd: dir, script, env });
    assert.equal(clean.status, 0, `a real check must pass the run, got:\n${clean.out}`);
    assert.match(clean.stdout, /PASS padding/);
  });
});

test("#2100: the twins step is a push step whose executor names the shipped-bytes guards, and each of them is in the tree", () => {
  const registry = readFileSync(join(ROOT, ".github", "scripts", "verifylocallib", "steps.tsv"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => line.split("\t"));
  const steps = registry.map((fields) => fields[0]);
  assert.ok(steps.includes("twins"), `steps.tsv carries no twins row, so no executor runs the guards that judge the shipped copies (its steps: ${steps.join(" ")})`);
  const row = registry.find((fields) => fields[0] === "twins");
  assert.equal(row[1], "push", "the twins step must be a push step, so the pre-push layer runs it for every committer");
  assert.equal(row[2], "step_twins");
  const lib = readdirSync(join(ROOT, ".github", "scripts", "verifylocallib"))
    .filter((file) => file.endsWith(".sh"))
    .map((file) => readFileSync(join(ROOT, ".github", "scripts", "verifylocallib", file), "utf8"))
    .join("\n");
  const body = /step_twins\(\) \{([\s\S]*?)\n\}/.exec(lib)?.[1] ?? "";
  assert.ok(/node --test \$suites\b/.test(body), "step_twins builds its suite list but never hands it to node --test, so nothing runs");
  const suites = [...body.matchAll(/suites="([^"]+)"/g)].flatMap((m) => m[1].split(" "));
  assert.deepEqual(
    [...suites].sort(),
    [
      "guards/depsmanifest.test.mjs",
      "guards/servicefolder-twins.test.mjs",
      "guards/shipmanifest.test.mjs",
      "guards/shippedmanifest/shippedmanifest-manifest.test.mjs",
      "guards/shippedmanifest/shippedmanifest-ship.test.mjs",
      "guards/shippedmanifest/shippedmanifest.test.mjs",
      "guards/templategolden-images.test.mjs",
      "guards/templategolden-piwork.test.mjs",
      "guards/templategolden.test.mjs",
    ],
    `the twins step runs ${suites.join(" ") || "nothing"}, not the shipped-bytes guards — a suite dropped or swapped here stops judging a copy the container executes, and a split suite named only by its old path stops running every half but one`,
  );
  for (const suite of suites) {
    assert.ok(existsSync(join(ROOT, suite)), `${suite} is named by the twins step and is not in the tree`);
  }
  assert.ok(existsSync(join(ROOT, "guards")), "guards/ is gone, so the pre-commit hook's twins pass takes its skip branch in this repo");
  const gatesRow = /\| `twins` \|([^\n]*)/.exec(readFileSync(join(ROOT, "docs", "architecture", "gates.md"), "utf8"))?.[1] ?? "";
  assert.ok(
    suites.every((suite) => gatesRow.includes(suite)),
    `the gates.md twins row does not name all the guards the executor runs, so the row and the executor can drift apart (its row: ${gatesRow.trim()})`,
  );
});

test("#594: a VERIFY_LOG whose directory does not exist is created — a step's sidecar log never fails the run", () => {
  withTempRepo((dir, g, script) => {
    writeFileSync(
      join(dir, "package.json"),
      `${JSON.stringify({ name: "fixture", version: "0.0.0", scripts: { complexity: "node -e \"console.log('# pass 1'); console.log('# fail 0'); console.log('# duration_ms 1')\"" } }, null, 2)}\n`,
    );
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "a complexity script"]);
    g(["checkout", "-q", "-b", "feature"]);
    writeFileSync(join(dir, "app.mjs"), "export const BASE = 1;\nexport const NEXT = 2;\n");
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "touch the app"]);
    const log = join(dir, "absent", "deeper", "verify-local.log");
    const r = run(["--only", "complexity"], { cwd: dir, script, env: { VERIFY_BASE: "main", VERIFY_LOG: log } });
    assert.equal(r.status, 0, `a log path outside the tree must not fail the step, got:\n${r.out}`);
    assert.match(r.stdout, /PASS complexity/);
    assert.doesNotMatch(r.out, /No such file or directory/);
    assert.match(readFileSync(`${log}.complexity`, "utf8"), /# pass 1/, "the step's sidecar log lands where VERIFY_LOG points");
  });
});

