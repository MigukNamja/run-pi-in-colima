/**
 * #513: the scoping layer — authored vs vendored vs rendered mirrors over
 * the real healthscope/healthpairs tools, a new RENDERED_SERVICE_MODULES
 * entry de-duplicating with no report edit, and the health ratchet's
 * byte-identical gate argv beside the JSON scores read.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { green, realHealthTools, run, scopingFixture } from "./report-helpers.mjs";

const SCOPES_OPTS = {
  health: {
    kpis: { file_count: 4, average_health: 4.5, hotspot_health: 2, worst_performer_path: "vito/front-end/src/widget.tsx", worst_performer_score: 2 },
    metrics: [
      { file_path: "afk-run/src/authored.mjs", score: 8 },
      { file_path: "afk-run/src/afkqueue.mjs", score: 6 },
      { file_path: ".sandcastle/afkqueue.mjs", score: 2 },
      { file_path: "vito/front-end/src/widget.tsx", score: 2 },
    ],
    findings: [
      { severity: "critical", file_path: "vito/front-end/src/widget.tsx", function_name: "render", reason: "render has cyclomatic complexity 30", health_impact: 1.2 },
      { severity: "high", file_path: ".sandcastle/afkqueue.mjs", function_name: "enqueue", reason: "enqueue has CRAP 30", health_impact: 0.9 },
      { severity: "medium", file_path: "afk-run/src/afkqueue.mjs", function_name: "enqueue", reason: "enqueue has cyclomatic complexity 10", health_impact: 0.5 },
    ],
  },
};

function scopedReport() {
  const f = scopingFixture(SCOPES_OPTS);
  const out = join(f.dir, "reports");
  const r = run(["--only", "health", "--out", out], { ...green(f), ...realHealthTools() }, f.dir);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return { f, out, md: readFileSync(join(out, "code-health.md"), "utf8") };
}

test("#513 the whole-tree headline keeps repowise's own numbers, and the authored scope is the authored-only truth", () => {
  const { f, md } = scopedReport();
  try {
    assert.match(md, /## Whole tree[\s\S]*?\*\*file_count\*\*: 4/, "the headline keeps repowise's own numbers verbatim");
    assert.match(md, /\*\*average_health\*\*: 4\.5\n/, "the whole-tree average is every analysed file, vendored and rendered included");
    const authored = md.slice(md.indexOf("## Authored"), md.indexOf("## Vendored"));
    assert.match(authored, /## Authored — 2 files, code this repo writes and improves/);
    assert.match(authored, /\*\*average_health\*\*: 7\.00/, "the authored scope is the authored-only truth — the rendered copy neither drags nor lifts it");
    assert.match(authored, /\*\*hotspot_health\*\*: 6\.00 \(`afk-run\/src\/afkqueue\.mjs`\)/);
    assert.match(authored, /\*\*critical\*\*: 0 · \*\*high\*\*: 0/);
    assert.ok(!authored.includes(".sandcastle"), "a .sandcastle copy scored as an authored file fails here — the pair is counted once, under its canonical source");
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("#513 vendored is ownership, not mirroring, and the rendered pair appears once under its canonical source", () => {
  const { f, md } = scopedReport();
  try {
    const vendored = md.slice(md.indexOf("## Vendored"), md.indexOf("## Rendered mirrors"));
    const mirrors = md.slice(md.indexOf("## Rendered mirrors"), md.indexOf("## Findings"));
    assert.match(vendored, /## Vendored — 1 file, code vendored under `vito\/front-end\/`/);
    assert.match(vendored, /\*\*average_health\*\*: 2\.00/);
    assert.match(vendored, /\*\*critical\*\*: 1 · \*\*high\*\*: 0/, "vendored is ownership, not mirroring — its counts are its own");
    assert.match(mirrors, /## Rendered mirrors — 1 file/);
    assert.match(mirrors, /\*\*average_health\*\*: 2\.00/);
    assert.match(mirrors, /\*\*high\*\*: 1/, "the pair's findings ride the copy where they were found");
    assert.match(mirrors, /- `\.sandcastle\/afkqueue\.mjs` ← `afk-run\/src\/afkqueue\.mjs`/);
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("#513 the scoping arithmetic is printed, not implied, and the scoping layer reads the per-file JSON", () => {
  const { f, out, md } = scopedReport();
  try {
    assert.match(md, /reconciliation: authored 2 \+ vendored 1 \+ rendered mirrors 1 = 4 analysed files/, "the scoping arithmetic is printed, not implied");
    const summary = readFileSync(join(out, "SUMMARY.md"), "utf8");
    assert.match(
      summary,
      /scoping: 2 authored · 1 vendored \(vito\/front-end\/\) · 1 rendered mirrors — 2\+1\+1 = 4 analysed files; the whole-tree headline keeps today's meaning, the authored scope is the progress view/,
      "the SUMMARY line is printed by the run in the coverage-basis voice",
    );
    const calls = readFileSync(join(f.dir, "bin", "repowise-calls.txt"), "utf8").trim().split("\n");
    assert.ok(calls.includes("health --recompute --format json"), "the scoping layer reads the per-file JSON");
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("#513 a new module in RENDERED_SERVICE_MODULES joins the de-duplication with no edit to the report", () => {
  const f = scopingFixture({
    renderedModule: "herdr-broker/herdr-broker-newgate.mjs",
    health: {
      kpis: { file_count: 6 },
      metrics: [
        { file_path: "afk-run/src/authored.mjs", score: 8 },
        { file_path: "afk-run/src/afkqueue.mjs", score: 6 },
        { file_path: "herdr/src/herdr-broker/herdr-broker-newgate.mjs", score: 4 },
        { file_path: ".sandcastle/afkqueue.mjs", score: 2 },
        { file_path: ".sandcastle/herdr-broker/herdr-broker-newgate.mjs", score: 5 },
        { file_path: "vito/front-end/src/widget.tsx", score: 3 },
      ],
      findings: [],
    },
  });
  try {
    const out = join(f.dir, "reports");
    const r = run(["--only", "health", "--out", out], { ...green(f), ...realHealthTools() }, f.dir);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const md = readFileSync(join(out, "code-health.md"), "utf8");
    const authored = md.slice(md.indexOf("## Authored"), md.indexOf("## Vendored"));
    const mirrors = md.slice(md.indexOf("## Rendered mirrors"), md.indexOf("## Findings"));
    assert.match(authored, /## Authored — 3 files/, "the canonical source stays authored");
    assert.match(authored, /\*\*hotspot_health\*\*: 4\.00 \(`herdr\/src\/herdr-broker\/herdr-broker-newgate\.mjs`\)/, "the new canonical is classified from the manifest, not a hand-copied list");
    assert.match(mirrors, /## Rendered mirrors — 2 files/);
    assert.match(mirrors, /- `\.sandcastle\/herdr-broker\/herdr-broker-newgate\.mjs` ← `herdr\/src\/herdr-broker\/herdr-broker-newgate\.mjs`/, "the new rendered copy collapsed onto its canonical with no edit to any report code");
    assert.match(md, /reconciliation: authored 3 \+ vendored 1 \+ rendered mirrors 2 = 6 analysed files/);
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("#513 the health ratchet's argument is byte-identical while the scores read JSON", () => {
  const f = scopingFixture({});
  try {
    const out = join(f.dir, "reports");
    const r = run(["--only", "health", "--out", out], { ...green(f), ...realHealthTools() }, f.dir);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const calls = readFileSync(join(f.dir, "bin", "repowise-calls.txt"), "utf8").trim().split("\n");
    assert.ok(calls.includes("health check HEAD...HEAD --format markdown"), "the gate's argv is untouched — the ratchet reads the same bytes");
    assert.ok(calls.includes("health --recompute --format json"), "the scores step reads JSON for the scoping layer");
    assert.ok(!calls.some((c) => c.startsWith("health --recompute --format md")), "no md-format scores call remains");
    const md = readFileSync(join(out, "code-health.md"), "utf8");
    assert.match(md, /scoping unavailable — the scoping layer could not read this repowise output \(healthscope\.err\)/, "an output the scoping layer cannot read degrades to the labelled raw scores");
    assert.match(md, /# scores --recompute/, "the raw scores still reach code-health.md");
    const summary = readFileSync(join(out, "SUMMARY.md"), "utf8");
    assert.match(summary, /scoping: unavailable — the scoping layer could not read this repowise output/, "the SUMMARY says the scopes were not computed");
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});
