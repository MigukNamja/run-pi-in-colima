/**
 * Seam: .github/scripts/test/verifylocal.test.mjs — the owner entry for `.github/scripts/verify-local.sh`,
 * the local CI mirror: the script's self-description — --list names the steps
 * in order, an unknown step is refused, and the script states its own limit (local
 * commands are not independent verification). The topic siblings continue the family:
 * -helpers (the run/withTempRepo/fake-tool fixtures), -orchestration (the orchestrator's
 * green/red/skip/strict semantics), -steps (one contract per step), -deps + -depsguards
 * (the requires provisioning), -suite (the change-scoped suite cell), -health +
 * -healthbin (the repowise boundary), -healthfloor (the touched-file floor, #682),
 * -suitehost (the bash gate and the egress-deny line).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, SCRIPT, STEPS, run } from "./verifylocal-helpers.mjs";

test("#413: --list names every step the workflows' local mirror runs, in order", () => {
  const r = run(["--list"]);
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(r.stdout.trim().split("\n"), STEPS);
});


test("#413: an unknown step is refused with the known list, never silently ignored", () => {
  const r = run(["--only", "nope"]);
  assert.equal(r.status, 2, "an unknown step must be a usage error, not a green run");
  assert.match(r.out, /unknown step nope \(known: deps comments secrets assertions docscope zanityledger agentsbudget health ccn filelength zanity prefixgroup depgraph reachability complexity suite soft\)/);
  const bare = run(["--only"]);
  assert.equal(bare.status, 2, "--only with no name must be refused");
});


test("#413: the script states its own limit — local commands are not independent verification", () => {
  const src = readFileSync(SCRIPT, "utf8");
  const help = readFileSync(join(ROOT, ".github", "scripts", "verifylocallib", "usage.txt"), "utf8");
  assert.match(help, /not independent verification/, "the help must say what this is, so it cannot be mistaken for CI");
  assert.match(src, /macOS divergences need a Mac|macOS divergences/, "the macOS job's purpose must be named where a reader looks");
  for (const step of STEPS) assert.match(src, new RegExp(`${step}\\)`), `step ${step} must have a dispatch arm`);
});
