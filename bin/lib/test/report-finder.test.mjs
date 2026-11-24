/**
 * #527: the repowise finder — the REPORT_REPOWISE override, the PATH
 * branch, the pinned venv copy, and the empty resolution that skips the
 * health steps instead of failing the report.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fixture, green, repowiseFreePath, run } from "./report-helpers.mjs";

test("#527 the finder's PATH branch resolves repowise when REPORT_REPOWISE is empty", () => {
  const f = fixture();
  try {
    const out = join(f.dir, "reports");
    const r = run(["--only", "health", "--out", out], green(f, { REPORT_REPOWISE: "", PATH: repowiseFreePath(join(f.dir, "bin")) }));
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /PASS code health/, "a resolved program runs the health pass — no skip and no install line");
    assert.match(
      readFileSync(join(f.dir, "bin", "repowise-calls.txt"), "utf8"),
      /^health --recompute --format json$/m,
      "the PATH stub answered the scores call — with the override empty, only `command -v repowise` could have resolved it",
    );
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("#527 the finder's venv branch resolves the pinned copy when neither the override nor PATH carries repowise", () => {
  const f = fixture();
  const venvBin = join(f.dir, ".local", "repowise-venv", "bin");
  mkdirSync(venvBin, { recursive: true });
  copyFileSync(f.repowise, join(venvBin, "repowise"));
  try {
    const out = join(f.dir, "reports");
    const r = run(["--only", "health", "--out", out], green(f, { REPORT_REPOWISE: "", HOME: f.dir, PATH: repowiseFreePath() }));
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /PASS code health/, "the venv copy resolved a program, so the health pass ran instead of skipping");
    assert.match(
      readFileSync(join(venvBin, "repowise-calls.txt"), "utf8"),
      /^health --recompute --format json$/m,
      "the pinned venv copy answered the scores call — no override, no PATH hit, so the $HOME/.local/repowise-venv branch is the only way the run found a program",
    );
    assert.ok(!existsSync(join(f.dir, "bin", "repowise-calls.txt")), "the fixture's own stub stayed unused — it is on no PATH this run searched");
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("#527 with no override, no PATH hit and no venv copy the finder comes back empty and the health steps skip loudly", () => {
  const f = fixture();
  try {
    const out = join(f.dir, "reports");
    const r = run(["--only", "health", "--out", out], green(f, { REPORT_REPOWISE: "", HOME: f.dir, PATH: repowiseFreePath() }));
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /SKIP code health — repowise missing/, "the empty finder return lands the loud skip, install line named");
    const pins = [...readFileSync(join(import.meta.dirname, "..", "..", "..", "bin", "lib", "slice", "tpl", "Dockerfile.afk.tpl"), "utf8").matchAll(/^ARG RW_VERSION=(\S+)$/gm)];
    assert.equal(pins.length, 1, "the template carries exactly one ARG RW_VERSION line");
    const pin = pins[0][1];
    assert.ok(r.stdout.includes(`uv tool install repowise==${pin}`), "the install line names the template's pinned version");
    assert.match(r.stdout, /SKIP health gate — repowise missing/);
    assert.ok(!existsSync(join(f.dir, "bin", "repowise-calls.txt")), "nothing resolved, so no program was invoked anywhere");
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});
