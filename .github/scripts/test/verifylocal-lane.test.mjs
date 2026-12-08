/**
 * Seam: .github/scripts/test/verifylocal-lane.test.mjs — the whole-tree run overlaps the repowise
 * steps with the suite yet prints every step in STEPS order with its own verdict and
 * took line, and a lane step's refusal still fails the run (#1041).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { run, withTempRepo } from "./verifylocal-helpers.mjs";

const STUBS = (failing) => `
step_health() { echo "$SECONDS" > "$LANE_STAMPS/health.start"; sleep 2; echo "   health body"; return 0; }
step_reachability() { sleep 1; echo "   reachability body"; return ${failing ? 1 : 0}; }
step_complexity() { echo "   complexity body"; return 0; }
step_suite() { echo "$SECONDS" > "$LANE_STAMPS/suite.start"; sleep 3; echo "   suite body"; return 0; }
`;

function laneRun(failing, args) {
  let result;
  withTempRepo((dir) => {
    const stamps = join(dir, "stamps");
    mkdirSync(stamps);
    appendFileSync(join(dir, ".github", "scripts", "verifylocallib", "steps.sh"), STUBS(failing));
    const script = join(dir, ".github", "scripts", "verify-local.sh");
    const r = run(args, { cwd: dir, script, env: { VERIFY_BASE: "main", LANE_STAMPS: stamps } });
    const startOf = (s) => Number(readFileSync(join(stamps, `${s}.start`), "utf8").trim());
    result = { ...r, gap: startOf("suite") - startOf("health") };
  });
  return result;
}

const ORDER = ["health", "reachability", "complexity", "suite"];
const ARGS = ["--all", ...ORDER.flatMap((s) => ["--only", s])];

test("#1041: --all overlaps the lane with the suite and keeps STEPS order", () => {
  const r = laneRun(false, ARGS);
  assert.equal(r.status, 0, r.out);
  const at = ORDER.map((s) => r.stdout.indexOf(`== ${s}\n`));
  assert.deepEqual([...at].sort((a, b) => a - b), at, "steps print in STEPS order");
  for (const s of ORDER) assert.match(r.stdout, new RegExp(`took ${s} \\d+s\\n   PASS ${s}`));
  assert.match(r.stdout, /4 passed, 0 failed/);
  assert.ok(r.gap < 2, `suite must start inside the lane, not after the serial steps: ${r.gap}s behind health`);
});

test("#1041: a lane step's refusal still fails the run and names the step", () => {
  const r = laneRun(true, ARGS);
  assert.equal(r.status, 1, r.out);
  assert.match(r.stdout, /FAIL reachability/);
  assert.match(r.stdout, /failed: reachability/);
});
