import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { scopeCheck, scoreDiffCoverage } from "../../src/diffcov.mjs";
import { landingsLines } from "../../src/scopenotice.mjs";
import { reportWaiverLines } from "../../src/afkq/afkq-nightreport.mjs";

const CLI = join(import.meta.dirname, "..", "..", "src", "diffcov.mjs");

function untraceableRepo(files) {
  const dir = mkdtempSync(join(tmpdir(), "untraceable-"));
  const git = (args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" });
  git(["init", "-q", "-b", "main"]);
  git(["config", "user.email", "t@example.invalid"]);
  git(["config", "user.name", "t"]);
  writeFileSync(join(dir, "base.txt"), "base\n");
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "base"]);
  git(["checkout", "-q", "-b", "afk/staging"]);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "landing"]);
  const lcovPath = join(dir, "capture.info");
  writeFileSync(lcovPath, "");
  return { dir, lcovPath, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("#870 waiveShell lands an unexempt shell diff and names the file; without it the refusal is unchanged", () => {
  const h = untraceableRepo({ "scripts/run.sh": "#!/usr/bin/env bash\n:\n" });
  try {
    const args = { root: h.dir, base: "main", head: "afk/staging", lcovPath: h.lcovPath };
    const refused = scoreDiffCoverage(args);
    assert.equal(refused.kind, "untraceable");
    const waived = scoreDiffCoverage({ ...args, waiveShell: true });
    assert.equal(waived.verdict, "pass");
    assert.deepEqual(waived.waivedShell, ["scripts/run.sh"]);
    assert.match(waived.detail, /waived .*scripts\/run\.sh/);
    assert.equal(scopeCheck({ root: h.dir, base: "main", head: "afk/staging", waiveShell: true }).verdict, "pass");
    assert.equal(scopeCheck({ root: h.dir, base: "main", head: "afk/staging" }).kind, "untraceable");
  } finally {
    h.cleanup();
  }
});

test("#870 the waiver covers only shell: an uncovered .mjs line on the same diff still refuses", () => {
  const h = untraceableRepo({ "scripts/run.sh": ":\n", "afk-run/src/new.mjs": "export const a = 1;\nexport const b = 2;\n" });
  try {
    const v = scoreDiffCoverage({ root: h.dir, base: "main", head: "afk/staging", lcovPath: h.lcovPath, waiveShell: true });
    assert.equal(v.verdict, "refuse");
    assert.notEqual(v.kind, "untraceable");
    assert.equal(v.waivedShell, undefined);
  } finally {
    h.cleanup();
  }
});

test("#870 the CLI reads AFK_HUMAN_ONLY: unset or 0 waives, 1 refuses", () => {
  const h = untraceableRepo({ "scripts/run.sh": ":\n" });
  try {
    const run = (value) => {
      const env = { ...process.env };
      delete env.AFK_HUMAN_ONLY;
      if (value !== undefined) env.AFK_HUMAN_ONLY = value;
      return spawnSync(process.execPath, [CLI, "--scope-check", "--root", h.dir, "--base", "main", "--head", "afk/staging"], { encoding: "utf8", env });
    };
    assert.equal(run(undefined).status, 0);
    assert.equal(run("0").status, 0);
    const on = run("1");
    assert.equal(on.status, 1);
    assert.match(on.stderr, /untraceable/);
  } finally {
    h.cleanup();
  }
});

test("#870 night.md lists each waived shell file under the waivers", () => {
  assert.deepEqual(reportWaiverLines(null, null, []), ["none"]);
  const lines = reportWaiverLines(null, null, [{ waivedShell: ["scripts/run.sh"] }, { waivedShell: ["scripts/run.sh", "a.sh"] }]);
  assert.equal(lines.length, 2);
  assert.match(lines[0], /`a\.sh` \(untraceable\)/);
  assert.match(lines[1], /`scripts\/run\.sh` \(untraceable\)/);
});

test("#870 the pre-night landing notice stops asking for a human when the lock is off", () => {
  const issues = [{ number: 9, body: "```paths\nscripts/run.sh\n```\n" }];
  assert.match(landingsLines(issues).join("\n"), /need a human to land/);
  assert.match(landingsLines(issues, true).join("\n"), /need a human to land/);
  assert.doesNotMatch(landingsLines(issues, false).join("\n"), /need a human to land|ready-for-human/);
});
