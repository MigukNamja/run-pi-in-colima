/**
 * Seam: .github/scripts/test/verifylocal.test.mjs — the owner entry for `.github/scripts/verify-local.sh`,
 * the local CI mirror: the script's self-description — --list names the steps
 * in order, an unknown step is refused, and the script states its own limit (local
 * commands are not independent verification) — plus what its summary says a skipped
 * step is (#1819: the step's own reason, never one guessed install hint for all).
 * The topic siblings continue the family:
 * -helpers (the run/withTempRepo/fake-tool fixtures), -orchestration (the orchestrator's
 * green/red/skip/strict semantics), -steps (one contract per step), -deps + -depsguards
 * (the requires provisioning), -suite (the change-scoped suite cell), -health +
 * -healthbin (the repowise boundary), -healthfloor (the touched-file floor, #682),
 * -suitehost (the bash gate).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT, SCRIPT, STEPS, minimalPathDir, run, withTempRepo } from "./verifylocal-helpers.mjs";

test("#413: --list names every step the workflows' local mirror runs, in order", () => {
  const r = run(["--list"]);
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(r.stdout.trim().split("\n"), STEPS);
});


test("#413: an unknown step is refused with the known list, never silently ignored", () => {
  const r = run(["--only", "nope"]);
  assert.equal(r.status, 2, "an unknown step must be a usage error, not a green run");
  assert.ok(r.out.includes(`unknown step nope (known: ${STEPS.join(" ")})`), `the refusal names the registry's steps: ${r.out}`);
  const bare = run(["--only"]);
  assert.equal(bare.status, 2, "--only with no name must be refused");
});


test("#413: the script states its own limit — local commands are not independent verification", () => {
  const src = readFileSync(SCRIPT, "utf8");
  const help = readFileSync(join(ROOT, ".github", "scripts", "verifylocallib", "usage.txt"), "utf8");
  assert.match(help, /not independent verification/, "the help must say what this is, so it cannot be mistaken for CI");
  assert.match(src, /macOS divergences need a Mac|macOS divergences/, "the macOS job's purpose must be named where a reader looks");
  assert.match(readFileSync(join(ROOT, ".github", "scripts", "verifylocallib", "lanes.sh"), "utf8"), /declare -F "\$func"/, "the mirror's dispatch refuses a row whose function is missing, instead of passing");
});


test("#1819: a by-design skip is summarised with the gate's own reason, never as a missing tool", () => {
  withTempRepo((dir, g, script) => {
    const r = run(["--only", "zanityledger"], { cwd: dir, script });
    assert.equal(r.status, 0, `a model layer with no url is a skip, not a failure, got:\n${r.out}`);
    assert.match(r.stdout, /0 passed, 0 failed, 1 skipped/, "the count stays exactly as it was");
    assert.match(
      r.stdout,
      /skipped: zanityledger — the gate skipped by design: infer: no url configured does not answer; semantic: no url configured does not answer \(a skip is never a pass\)/,
      "the step's own reason reaches the summary, whole",
    );
    assert.ok(!/install the tool to cover them/.test(r.stdout), "a by-design skip must never read as a coverage hole");
  });
});


test("#1819: a by-design skip and a missing tool skip side by side, each keeping its own reason", () => {
  withTempRepo((dir, g, script) => {
    const home = mkdtempSync(join(tmpdir(), "verifylocal-home-"));
    const bin = minimalPathDir(["git", "mktemp", "node", "sed", "grep"]);
    try {
      const r = run(["--only", "secrets", "--only", "zanityledger"], { cwd: dir, script, env: { PATH: bin, HOME: home } });
      assert.equal(r.status, 0, `two skips are still not a failure, got:\n${r.out}`);
      assert.match(r.stdout, /0 passed, 0 failed, 2 skipped/);
      assert.match(r.stdout, /skipped: secrets — the tool is missing: install gitleaks/, "a real gap keeps its name and its install line");
      assert.match(r.stdout, /skipped: zanityledger — the gate skipped by design:/, "the other is called what it is");
      assert.ok(!/install the tool to cover them/.test(r.stdout), "one guessed hint never stands in for both reasons");
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(bin, { recursive: true, force: true });
    }
  });
});


test("#2214: a step whose gate output carries an unparsable verdict line fails closed, never reads as skip or pass", () => {
  withTempRepo((dir, g, script) => {
    writeFileSync(
      join(dir, ".github", "scripts", "zanityledger.mjs"),
      `console.log("gate-verdict: {not json");`,
    );
    const r = run(["--only", "zanityledger"], { cwd: dir, script });
    assert.equal(r.status, 1, `a fail-closed step must fail the run, got:\n${r.out}`);
    assert.match(r.stdout, /1 failed/, "the step fails, it does not skip or pass");
    assert.match(r.stdout, /failed: zanityledger/);
    assert.ok(!/skipped: zanityledger/.test(r.stdout), "an unreadable verdict is never read as a skip");
  });
});


test("#1819: a reason carrying quotes reaches the summary as the gate wrote it, not as it was escaped", () => {
  withTempRepo((dir, g, script) => {
    writeFileSync(
      join(dir, ".github", "scripts", "zanityledger.mjs"),
      `console.log("gate-verdict: " + JSON.stringify({ gate: "zanityledger", status: "skip", reason: 'say "hi"; "bye", "ok"', failureClass: null, items: [] }));`,
    );
    const r = run(["--only", "zanityledger"], { cwd: dir, script });
    assert.equal(r.status, 0, r.out);
    assert.match(
      r.stdout,
      /skipped: zanityledger — the gate skipped by design: say "hi"; "bye", "ok" \(a skip is never a pass\)/,
      "the verdict is parsed, not sliced: quotes and a comma inside the reason survive",
    );
  });
});
