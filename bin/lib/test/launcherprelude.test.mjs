/**
 * Seam: bin/lib/test/launcherprelude.test.mjs — the launch notices' fail-soft contract over the
 * real launchers (#2248): a notice module that cannot be sourced warns and the launch continues,
 * while the advisor-stage module missing is a refusal — the same bytes from bin/afk.sh and
 * bin/tui.sh, each in its own launcher's error style.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { launcherSandbox, launchLauncher } from "./gitleakspin-launchers.mjs";

const ESC = "\u001b";
const afkWarn = (msg) => `${ESC}[33mWARNING:${ESC}[0m ${msg}`;
const afkDie = (msg) => `${ESC}[31mERROR:${ESC}[0m ${msg}`;
const plainWarn = (msg) => `WARNING: ${msg}`;
const plainDie = (msg) => `ERROR: ${msg}`;

const GITLEAKS_MSG = "bin/lib/gitleakspin.sh could not be sourced — this launch runs without the gitleaks notice.";
const ZANITY_MSG = "bin/lib/zanitynotice.sh could not be sourced — this launch runs without the zanity notice.";
const ADV_MISSING = "bin/lib/advisorstage.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers).";

const LAUNCHERS = [
  { script: "afk.sh", runner: "--offline --no tsx .sandcastle/main.mts", warn: afkWarn, die: afkDie },
  { script: "tui.sh", runner: "--yes tsx .sandcastle/tui.mts", warn: plainWarn, die: plainDie },
];

test("#2248 the prelude owns the notice trio and defines its own emission", () => {
  const src = readFileSync(join(import.meta.dirname, "..", "launcherprelude.sh"), "utf8");
  assert.match(src, /^launcher_notices\(\) \{/m, "bin/lib/launcherprelude.sh defines the one notice step");
  for (const sym of ["advisorstage_promote", "gitleakspin_notice", "gitleakspin_refresh", "zanitynotice", "zanitynotice_refresh"]) {
    assert.ok(src.includes(sym), `the prelude must own ${sym}`);
  }
  assert.match(src, /WARNING:/, "the prelude defines its own warn emission, so neither launcher carries one");
});

test("#2248 both launchers: a notice module that cannot be sourced warns and the launch continues", () => {
  for (const { script, runner, warn } of LAUNCHERS) {
    const dir = launcherSandbox();
    try {
      rmSync(join(dir, "bin", "lib", "gitleakspin.sh"));
      const r = launchLauncher(dir, script);
      assert.equal(r.status, 0, `${script}: the gitleaks notice is fail-soft — the launch must continue: ${r.stderr}`);
      assert.ok(r.stderr.includes(warn(GITLEAKS_MSG)), `${script}: the gitleakspin source failure warns, in ${script}'s own style; stderr:\n${r.stderr}`);
      assert.ok(r.stderr.includes(warn(ZANITY_MSG)), `${script}: the absent zanity notice module warns fail-soft too; stderr:\n${r.stderr}`);
      assert.ok(readFileSync(join(dir, "npx.log"), "utf8").includes(runner), `${script}: the launch reached the runner after both notice warnings`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("#2248 both launchers: the advisor-stage module missing is a refusal, in each launcher's own error style", () => {
  for (const { script, runner, die } of LAUNCHERS) {
    const dir = launcherSandbox();
    try {
      rmSync(join(dir, "bin", "lib", "advisorstage.sh"));
      const r = launchLauncher(dir, script);
      assert.equal(r.status, 1, `${script}: the advisor-stage refusal exits 1; stderr:\n${r.stderr}`);
      assert.ok(r.stderr.includes(die(ADV_MISSING)), `${script}: the missing advisor-stage module refuses with the shipped message; stderr:\n${r.stderr}`);
      assert.ok(!existsSync(join(dir, "npx.log")) || !readFileSync(join(dir, "npx.log"), "utf8").includes(runner), `${script}: the refusal fires before the runner starts`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});