/**
 * The ingest contract: the repowise stub's argv law (#512), the failed
 * ingest's estimated-basis fallback with its named log (#476), and the
 * --only health run that keeps the estimated basis when nothing was
 * ingested.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixture, green, run } from "./report-helpers.mjs";

test("#476 a failed ingest falls back to the estimated basis and names the log", () => {
  const f = fixture();
  try {
    const out = join(f.dir, "reports");
    const r = run(["--out", out], green(f, { FAKE_COVERAGE_RC: "1" }));
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /PASS js coverage/, "the conversion itself still passed");
    const summary = readFileSync(join(out, "SUMMARY.md"), "utf8");
    assert.match(summary, /coverage basis: estimated — the measured capture \(coverage\/\) could not be ingested/);
    assert.match(summary, /coverage-ingest\.log/);
    assert.match(summary, /repowise coverage add exited 1/, "the fallback names the failing command and its exit, never '(may not have run)'");
    assert.match(summary, /even after one 'repowise init --no-editor-setup' re-init and retry/, "the fallback says the report already re-inited and retried — a persisting failure is a broken ingest, not a missing prerequisite a rerun would fix");
    assert.match(summary, /- \*\*PASS\*\* `code health` — estimated: the coverage capture was not ingested — code-health\.md/, "the ingest failure is named on the verdict line, not only in the basis section");
    assert.match(readFileSync(join(out, "coverage-ingest.log"), "utf8"), /coverage add exited 1 — .*running 'repowise init --no-editor-setup' once and retrying/, "the log records the refusal, the re-init it triggered and why");
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("#512 the repowise stub is an argv contract: it refuses anything but the existing report paths, one or both", () => {
  const f = fixture();
  try {
    const lcov = join(f.dir, "coverage", "js-lcov.info");
    const blcov = join(f.dir, "coverage", "bashcov-lcov.info");
    mkdirSync(join(f.dir, "coverage"));
    writeFileSync(lcov, "TN:js\nSF:afk-run/src/afkqueue.mjs\nDA:1,1\nLF:1\nLH:1\nend_of_record\n");
    writeFileSync(blcov, "TN:bash\nSF:bin/report.sh\nDA:1,1\nLF:1\nLH:1\nend_of_record\n");
    const refused = spawnSync(f.repowise, ["coverage", "add", lcov, `PATH=${f.dir}`], { encoding: "utf8" });
    assert.equal(refused.status, 64, "the PATH=<root> positional is a report path to repowise 0.60.1 and matches no file — the stub must refuse it, never exit 0 on argv shape");
    assert.match(refused.stderr, /coverage add refused argv/, "the refusal says what it refused, so a fallback basis is diagnosable from the log");
    assert.match(readFileSync(join(f.dir, "bin", "repowise-calls.txt"), "utf8"), /PATH=/, "the refused argv is recorded before the refusal");
    const accepted = spawnSync(f.repowise, ["coverage", "add", lcov], { encoding: "utf8" });
    assert.equal(accepted.status, 0, accepted.stderr);
    const acceptedBoth = spawnSync(f.repowise, ["coverage", "add", blcov, lcov], { encoding: "utf8" });
    assert.equal(acceptedBoth.status, 0, acceptedBoth.stderr);
    assert.match(
      readFileSync(join(f.dir, "bin", "repowise-calls.txt"), "utf8"),
      /^coverage add \S+coverage\/bashcov-lcov\.info \S+coverage\/js-lcov\.info\n$/m,
      "both captures ride one call in either order — that is the form report.sh issues on a traced run",
    );
    const missing = spawnSync(f.repowise, ["coverage", "add", join(f.dir, "coverage", "absent.info")], { encoding: "utf8" });
    assert.equal(missing.status, 64, "a path matching no file is refused (#510: the missing-file case must stay loud)");
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("#476 --only health on a report without a capture keeps the estimated basis", () => {
  const f = fixture();
  try {
    const out = join(f.dir, "health-only");
    const r = run(["--only", "health", "--out", out], green(f));
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const summary = readFileSync(join(out, "SUMMARY.md"), "utf8");
    assert.match(summary, /coverage basis: estimated — no JS\/TS or shell line coverage was ingested/);
    assert.match(summary, /- \*\*PASS\*\* `code health` — estimated: no coverage input/, "the health-only run carries the same estimated marker");
    assert.match(readFileSync(join(out, "code-health.md"), "utf8"), /coverage basis: estimated/);
    assert.ok(!existsSync(join(out, "coverage-ingest.log")), "nothing was ingested — there was nothing to ingest");
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});
