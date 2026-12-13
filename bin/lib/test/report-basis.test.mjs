/**
 * #2024: the basis's state token carries the verdict, never its prose — a
 * capture repowise never consumed is named present-but-unconsumed on the
 * verdict line, and prose alone (a basis emitted without a token) fails
 * loudly instead of buying a plausible verdict.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { repowiseFreePath } from "./report-helpers.mjs";
import { join } from "node:path";
import { ROOT } from "./report-helpers.mjs";

const LIB = join(ROOT, "bin", "lib", "reportlib");

function basisVerdict(opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), "basis-"));
  try {
    if (opts.capture) {
      mkdirSync(join(dir, "out", "coverage"), { recursive: true });
      writeFileSync(join(dir, "out", "coverage", "js-lcov.info"), "TN:js\nSF:afk-run/src/afkqueue.mjs\nDA:1,1\nLF:1\nLH:1\nend_of_record\n");
    }
    const emit = opts.prose === undefined ? "report_coverage_basis" : `REPORT_BASIS=${JSON.stringify(opts.prose)}`;
    const body = [
      "set -u",
      `OUT="${dir}/out"`,
      `SUMMARY="${dir}/SUMMARY.md"`,
      "RAN=() FAILED=() SKIPPED=()",
      ': >"$SUMMARY"',
      `source "${LIB}/markers.sh"`,
      `source "${LIB}/repowise.sh"`,
      `source "${LIB}/coverage.sh"`,
      `source "${LIB}/health.sh"`,
      emit,
      "report_health_pass",
    ].join("\n");
    const env = { PATH: repowiseFreePath(), HOME: dir };
    return spawnSync("bash", ["-c", body], { cwd: dir, encoding: "utf8", env });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("#2024 a capture repowise never consumed is named present-but-unconsumed on the verdict line, never as no input", () => {
  const r = basisVerdict({ capture: true });
  assert.equal(r.stderr, "", "a capture found with no repowise on PATH needs no tool of any kind");
  assert.match(
    r.stdout,
    /PASS\s+code health — estimated: the coverage capture was not consumed — code-health\.md/,
    `the capture's own state names the verdict, not the default arm (stderr: ${r.stderr})`,
  );
  assert.doesNotMatch(r.stdout, /no coverage input/, "the verdict never denies a capture whose existence is the state it names");
});

test("#2024 a basis emitted without a state token fails loudly instead of buying a verdict from its prose", () => {
  const r = basisVerdict({ prose: "measured — coverage/js-lcov.info (some new literal, no token)" });
  assert.equal(r.stderr, "", "the loud refusal renders from builtins alone");
  assert.match(r.stdout, /FAIL\s+code health — the coverage basis carried no state token/, "a basis with no token is a coverage.sh gap, named as one");
  assert.doesNotMatch(r.stdout, /PASS\s+code health/, "prose alone never buys a verdict — the arm this ticket's default case hid behind");
});
