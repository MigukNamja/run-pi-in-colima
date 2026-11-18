import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixture, green, run } from "./report-helpers.mjs";

function repoWith(marker) {
  const f = fixture();
  const repo = join(f.dir, "repo");
  mkdirSync(join(repo, ".sandcastle"), { recursive: true });
  spawnSync("git", ["init", "-q"], { cwd: repo });
  if (marker) writeFileSync(join(repo, ".sandcastle", "landing-refused.json"), marker);
  return { ...f, repo };
}

test("#693: a landing-refused marker gives SUMMARY.md its own REFUSED status line and never changes the verdict counts", () => {
  const f = repoWith('{"kind":"untraceable","tickets":[661,662],"detail":"x"}\n');
  try {
    const out = join(f.dir, "reports");
    const r = run(["--only", "tests", "--trace", "--out", out], green(f), f.repo);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const summary = readFileSync(join(out, "SUMMARY.md"), "utf8");
    assert.match(summary, /^- \*\*REFUSED\*\* `landing` — .*kind untraceable, tickets 661,662\) — ready-for-human: the run exited 3/m);
    assert.match(summary, /2 passed, 0 failed, 1 skipped/);
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("#693: no marker, no REFUSED line", () => {
  const f = repoWith(null);
  try {
    const out = join(f.dir, "reports");
    run(["--only", "tests", "--trace", "--out", out], green(f), f.repo);
    assert.ok(!readFileSync(join(out, "SUMMARY.md"), "utf8").includes("REFUSED"));
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});
