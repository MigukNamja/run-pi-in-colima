/**
 * Seam: the reachability step of the local CI mirror (gates.md row
 * "reachability", #646). `repowise health check` judges code shape only — its
 * change comparison never carries `untested_complexity` — so the step records
 * the comparison's answer, then reads the working-tree analysis for the
 * touched authored production files alone. These tests pin the step's
 * contract against a stubbed repowise and the captured 0.60.1 fixtures: the
 * judged set (touched `.mjs`/`.sh` production files, never test, fixtures,
 * `vito/front-end/` or `.sandcastle/`), the basis words on every finding
 * (`measured` / `estimated — pairing-based reach` / `unverified — capture
 * provenance not established` — only `measured` may support a refusal), the
 * advisory exit (findings never fail), and the fail-closed exits (a failed or
 * unreadable analysis is exit 1; an absent tool is verify-local's SKIP-loudly
 * 3, FAIL under --strict).
 */

import assert from "node:assert/strict";

import { test } from "node:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CHANGE_FIXTURE, SNAPSHOT_FIXTURE, withReachabilityRepo, reachabilityStub, runGate } from "./reachability-helpers.mjs";

test("#646: the judged set is the touched authored production files — repowise never runs when nothing qualifies", () => {
  withReachabilityRepo((dir, g) => {
    g(["checkout", "-q", "main"]);
    g(["commit", "-qam", "docs only", "--allow-empty"]);
    writeFileSync(join(dir, "NOTES.md"), "a doc, not code\n");
    const { stubPath } = reachabilityStub(dir);
    const log = join(dir, "rw-args.log");
    const r = runGate(dir, "main", stubPath, { RW_LOG: log });
    assert.equal(r.status, 0, r.out);
    assert.match(r.stdout, /no authored production \.mjs\/\.sh files touched — nothing to judge/);
    assert.ok(!existsSync(log) || readFileSync(log, "utf8").trim() === "", "repowise must never be invoked on an empty judged set");
  });
});

test("#646: only the touched files are judged — the tool's other findings are out of scope", () => {
  withReachabilityRepo((dir, g) => {
    g(["checkout", "-q", "main"]);
    mkdirSync(join(dir, "lib"), { recursive: true });
    writeFileSync(join(dir, "lib", "new.mjs"), "export const fresh = 1;\n");
    const { stubPath, stubEnv } = reachabilityStub(dir, { RW_CHECK_JSON: CHANGE_FIXTURE, RW_RECOMPUTE_JSON: SNAPSHOT_FIXTURE });
    const r = runGate(dir, "main", stubPath, stubEnv);
    assert.equal(r.status, 0, r.out);
    assert.match(r.stdout, /no untested-complexity findings on the 1 touched production file\(s\)/);
  });
});

test("#646: test paths and excluded trees never enter the judged set", () => {
  withReachabilityRepo((dir, g) => {
    g(["checkout", "-q", "main"]);
    mkdirSync(join(dir, "harness", "fixtures"), { recursive: true }); mkdirSync(join(dir, "test"), { recursive: true });
    mkdirSync(join(dir, "vito", "front-end", "src"), { recursive: true });
    mkdirSync(join(dir, ".sandcastle"), { recursive: true });
    writeFileSync(join(dir, "test", "thing.test.mjs"), "import test from 'node:test';\n");
    writeFileSync(join(dir, "harness", "fixtures", "x.mjs"), "export const x = 1;\n");
    writeFileSync(join(dir, "vito", "front-end", "src", "widget.mjs"), "export const widget = 1;\n");
    writeFileSync(join(dir, ".sandcastle", "tool.mjs"), "export const tool = 1;\n");
    g(["add", "-A"]);
    g(["commit", "-qm", "only excluded paths"]);
    const { stubPath } = reachabilityStub(dir);
    const r = runGate(dir, "main", stubPath);
    assert.equal(r.status, 0, r.out);
    assert.match(r.stdout, /no authored production \.mjs\/\.sh files touched/);
  });
});
