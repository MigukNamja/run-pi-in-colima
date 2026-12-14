import assert from "node:assert/strict";

import { test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CHANGE_FIXTURE, SNAPSHOT_FIXTURE, withReachabilityRepo, reachabilityStub, stubJson, runGate } from "./reachability-helpers.mjs";

test("#646: the real 0.60.1 snapshot drives the report — the comparison line, the snapshot line, the basis words, the summary", () => {
  withReachabilityRepo((dir) => {
    const { stubPath, stubEnv } = reachabilityStub(dir, { RW_CHECK_JSON: CHANGE_FIXTURE, RW_RECOMPUTE_JSON: SNAPSHOT_FIXTURE });
    const log = join(dir, "rw-args.log");
    const r = runGate(dir, "main", stubPath, { ...stubEnv, RW_LOG: log });
    assert.equal(r.status, 0, r.out);
    const args = (i) => readFileSync(log, "utf8").trim().split("\n")[i];
    assert.match(args(0), /^health check main\.\.\.HEAD --format json$/);
    assert.match(args(1), /^health --recompute --scope production --format json$/);
    assert.match(r.stdout, /comparison main\.\.\.HEAD — the change gate carries no untested-complexity findings \(it judges code shape only\), snapshot follows/);
    assert.match(r.stdout, /snapshot — no base comparison available, touched files only/);
    assert.match(r.stdout, /vito\/back-end\/src\/cockpit\.mjs:448 projectRun CRAP 31\.6 \[medium\] — estimated — pairing-based reach/);
    assert.match(r.stdout, /bin\/afk-doctor\.sh:\d+ afkdoctor_pin_scan CRAP 42 \[medium\] — unverified — capture provenance not established/);
    assert.match(r.stdout, /2 function\(s\) flagged \(0 measured, 1 estimated, 1 unverified\); only a measured finding may support a refusal/);
  });
});

test("#646: an unresolvable base is recorded and the snapshot still answers — exit 0", () => {
  withReachabilityRepo((dir) => {
    const { stubPath, stubEnv } = reachabilityStub(dir, { RW_CHECK_JSON: "rc2", RW_RECOMPUTE_JSON: SNAPSHOT_FIXTURE });
    const r = runGate(dir, "main", stubPath, stubEnv);
    assert.equal(r.status, 0, r.out);
    assert.match(r.stdout, /comparison main\.\.\.HEAD — could not evaluate \(Could not resolve 'does-not-exist' to a commit[^)]*\), snapshot follows/);
    assert.match(r.stdout, /snapshot — no base comparison available, touched files only/);
    assert.match(r.stdout, /2 function\(s\) flagged/);
  });
});

test("#646: an unreadable comparison output is recorded and the snapshot still answers — exit 0", () => {
  withReachabilityRepo((dir) => {
    const { stubPath, stubEnv } = reachabilityStub(dir, { RW_CHECK_JSON: "garbage", RW_RECOMPUTE_JSON: SNAPSHOT_FIXTURE });
    const r = runGate(dir, "main", stubPath, stubEnv);
    assert.equal(r.status, 0, r.out);
    assert.match(r.stdout, /comparison main\.\.\.HEAD — output unreadable, snapshot follows/);
  });
});

test("#646: if a tool ever carries the biomarker in the comparison, the step reports it", () => {
  withReachabilityRepo((dir) => {
    const { stubPath, stubEnv } = reachabilityStub(dir, {
      RW_CHECK_JSON: stubJson(dir, "future-tool.json", { findings: [{ rule: "untested_complexity", severity: "medium", file_path: "vito/back-end/src/cockpit.mjs" }] }),
      RW_RECOMPUTE_JSON: SNAPSHOT_FIXTURE,
    });
    const r = runGate(dir, "main", stubPath, stubEnv);
    assert.equal(r.status, 0, r.out);
    assert.match(r.stdout, /comparison main\.\.\.HEAD — the change gate carries 1 untested-complexity finding\(s\)/);
  });
});
