import assert from "node:assert/strict";

import { test } from "node:test";
import { withReachabilityRepo, reachabilityStub, stubJson, runGate } from "./reachability-helpers.mjs";

test("#646: a measured finding is worded measured — the only basis that may support a refusal", () => {
  withReachabilityRepo((dir) => {
    const { stubPath, stubEnv } = reachabilityStub(dir, {
      RW_RECOMPUTE_JSON: stubJson(dir, "measured.json", {
        findings: [{
          biomarker_type: "untested_complexity",
          severity: "high",
          file_path: "vito/back-end/src/cockpit.mjs",
          function_name: "projectRun",
          health_impact: 12.5,
          details: { crap: 150, ccn: 15, coverage_basis: "measured", coverage_pct: 0, coverage_tier: "none", symbol_line: 448 },
          reason: "measured capture says uncovered",
        }],
      }),
    });
    const r = runGate(dir, "main", stubPath, stubEnv);
    assert.equal(r.status, 0, "advisory — even a measured finding never fails the step");
    assert.match(r.stdout, /vito\/back-end\/src\/cockpit\.mjs:448 projectRun CRAP 150 \[high\] — measured/);
    assert.match(r.stdout, /1 function\(s\) flagged \(1 measured, 0 estimated, 0 unverified\)/);
  });
});

test("#646: a directly-called function is worded estimated — pairing-based reach, never a refusal", () => {
  withReachabilityRepo((dir) => {
    const { stubPath, stubEnv } = reachabilityStub(dir, {
      RW_RECOMPUTE_JSON: stubJson(dir, "direct.json", {
        findings: [{
          biomarker_type: "untested_complexity",
          severity: "medium",
          file_path: "vito/back-end/src/cockpit.mjs",
          function_name: "projectRun",
          details: { crap: 60, ccn: 9, coverage_basis: "estimated", coverage_tier: "direct", symbol_line: 448 },
        }],
      }),
    });
    const r = runGate(dir, "main", stubPath, stubEnv);
    assert.equal(r.status, 0, r.out);
    assert.match(r.stdout, /projectRun CRAP 60 \[medium\] — estimated — pairing-based reach/);
    assert.match(r.stdout, /1 function\(s\) flagged \(0 measured, 1 estimated, 0 unverified\)/);
  });
});
