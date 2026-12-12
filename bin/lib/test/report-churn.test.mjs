/**
 * #513: churn footnotes — the commit-count note on a moved-or-split file
 * and the iterative work that correctly stays unfootnoted.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { green, realHealthTools, run, scopingFixture } from "./report-helpers.mjs";

test("#513 churn artifacts are footnoted with their commit counts; short-history churn is named, real work is not", () => {
  const f = scopingFixture({
    health: {
      kpis: { file_count: 2 },
      metrics: [
        { file_path: "afk-run/src/moved-once.mjs", score: 8 },
        { file_path: "afk-run/src/iterated.mjs", score: 7 },
      ],
      findings: [
        { severity: "critical", file_path: "afk-run/src/moved-once.mjs", function_name: "", reason: "90-day churn rewrote 190.3x the file's size", health_impact: 1.4, biomarker_type: "churn_risk" },
        { severity: "high", file_path: "afk-run/src/iterated.mjs", function_name: "run", reason: "90-day churn rewrote 2.1x the file's size", health_impact: 0.9, biomarker_type: "churn_risk" },
      ],
    },
  });
  const id = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
  const add = () => spawnSync("git", ["-C", f.dir, "add", "-A"], { encoding: "utf8" });
  const commit = (msg) => {
    const staged = add();
    assert.equal(staged.status, 0, `git add failed: ${staged.stderr || staged.error}`);
    const recorded = spawnSync("git", ["-C", f.dir, "commit", "-qm", msg], { encoding: "utf8", env: { ...process.env, ...id } });
    assert.equal(recorded.status, 0, `git commit failed: ${recorded.stderr || recorded.error}`);
  };
  writeFileSync(join(f.dir, "afk-run", "src", "moved-once.mjs"), "export const m = 1;\n");
  writeFileSync(join(f.dir, "afk-run", "src", "iterated.mjs"), "export const i = 1;\n");
  commit("two churn files");
  writeFileSync(join(f.dir, "afk-run", "src", "moved-once.mjs"), "export const m = 2;\n");
  commit("moved-once rewritten once — a move or split, one commit of work");
  writeFileSync(join(f.dir, "afk-run", "src", "iterated.mjs"), "export const i = 2;\n");
  commit("iterated 2");
  writeFileSync(join(f.dir, "afk-run", "src", "iterated.mjs"), "export const i = 3;\n");
  commit("iterated 3");
  try {
    const out = join(f.dir, "reports");
    const r = run(["--only", "health", "--out", out], { ...green(f), ...realHealthTools() }, f.dir);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const md = readFileSync(join(out, "code-health.md"), "utf8");
    assert.match(
      md,
      /churn ranking: `afk-run\/src\/moved-once\.mjs` \(2 commits in 90 days\) — at these paths the churn marker measures a move or a split, not iterative work; discount it when reading the rankings\./,
      "the artifact's 190x churn marker is footnoted with the commit count that produced it",
    );
    assert.ok(!/iterated\.mjs` \(/.test(md), "three commits of iterative work is not footnoted as a move");
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});
