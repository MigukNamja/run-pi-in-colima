import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { launcherSandbox, launchLauncher } from "./gitleakspin-launchers.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const ESC = "";
const afkDie = (msg) => `${ESC}[31mERROR:${ESC}[0m ${msg}`;
const plainDie = (msg) => `ERROR: ${msg}`;
const MISSING_MSG = (mod) => `bin/lib/${mod}.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers).`;

const sourceOrder = (rel) =>
  readFileSync(resolve(ROOT, rel), "utf8")
    .split("\n")
    .filter((line) => /^\s*source\s+/.test(line))
    .map((line) => {
      const rest = line.replace(/^\s*source\s+/, "");
      const self = /^"?\$\(dirname "\$\{BASH_SOURCE\[0\]\}"\)\/([^"\s]+).*/.exec(rest);
      if (self) return `bin/${self[1]}`;
      return rest.replace(/\s+2>.*$/, "").replaceAll('"', "").replace(/\\\s*$/, "").trim();
    });

test("#2284 both launchers source the skeleton in one pinned order", () => {
  assert.deepEqual(sourceOrder("bin/afk.sh"), [
    "bin/lib/launchersession.sh", "bin/lib/verdicts.sh", "bin/lib/launcherlib.sh", "bin/lib/launcherprelude.sh",
    "bin/lib/afksync.sh", "bin/lib/afkreport.sh", "bin/lib/afklogrotate.sh", "bin/lib/afkrunlog.sh", "bin/lib/afkpostrun.sh"],
  "the launch skeleton is sourced once, in order: session, verdicts, launcherlib, prelude, then the AFK tail");
  assert.deepEqual(sourceOrder("bin/tui.sh"), [
    "bin/lib/launchersession.sh", "bin/lib/verdicts.sh", "bin/lib/launcherlib.sh", "bin/lib/herdrrelease.sh", "bin/lib/launcherprelude.sh"],
  "the launch skeleton is sourced once, in order: session, verdicts, launcherlib, herdrrelease, prelude");
});

test("#2284 the session module owns the repo root: sourcing it from anywhere lands on the repo root", () => {
  const dir = launcherSandbox();
  try {
    const r = spawnSync("bash", ["-c", `cd / && source ${JSON.stringify(join(dir, "bin", "lib", "launchersession.sh"))} && pwd -P`], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), realpathSync(dir), "pwd -P, not pwd: the reference is physical and macOS keeps TMPDIR under the /var -> /private/var symlink, so the logical path a cd leaves can never equal realpathSync there; -P changes nothing on a host whose tmpdir is not symlinked");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

const SKELETON = [
  ["afk.sh", afkDie, "--offline --no tsx .sandcastle/main.mts", ["launchersession", "verdicts", "launcherlib", "launcherprelude"]],
  ["tui.sh", plainDie, "--yes tsx .sandcastle/tui.mts", ["launchersession", "verdicts", "launcherlib", "herdrrelease", "launcherprelude"]],
];

for (const [script, die, runner, mods] of SKELETON) {
  for (const mod of mods) {
    test(`#2284 ${script} refuses a missing bin/lib/${mod}.sh by name and repair, before any exec`, () => {
      const dir = launcherSandbox();
      try {
        rmSync(join(dir, "bin", "lib", `${mod}.sh`));
        const r = launchLauncher(dir, script);
        assert.equal(r.status, 1, `${script}: the ${mod} refusal exits 1; stderr:\n${r.stderr}`);
        assert.ok(r.stderr.includes(die(MISSING_MSG(mod))), `${script}: the missing ${mod} refuses with the shipped message in ${script}'s own style; stderr:\n${r.stderr}`);
        assert.ok(!existsSync(join(dir, "npx.log")) || !readFileSync(join(dir, "npx.log"), "utf8").includes(runner), `${script}: the refusal fires before the runner starts`);
      } finally { rmSync(dir, { recursive: true, force: true }); }
    });
  }
}
