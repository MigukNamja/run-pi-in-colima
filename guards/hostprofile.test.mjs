import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { WORK_DIRNAME, WORK_TARGET, SEED_TARGET } from "../vito/cezar-launch/src/cezarlaunch/cezarlaunch-clone.mjs";
import { workPath } from "../vito/cezar-launch/src/cezarlaunch/cezarlaunch-setup.mjs";
import { LAUNCHER_COMMAND } from "../vito/cezar-launch/src/cezarlaunch/cezarlaunch-shared.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const DIR = join(ROOT, "scripts", "host-profile");
const SCRIPT = join(DIR, "host-profile.sh");
const text = readFileSync(SCRIPT, "utf8");
const cezarText = readFileSync(join(DIR, "hp-cezar.sh"), "utf8");

function cezarFns() {
  return cezarText;
}

function runFns({ target = "cezar", env = {}, home, bin, args = "" } = {}) {
  const prelude = [
    "clean() { cat; }",
    "with_timeout() { \"$@\"; }",
    "root_is_denied() { return 1; }",
    `target=${target}`,
    cezarFns(),
    `cezar_lines ${args}`,
  ].join("\n");
  return spawnSync("bash", ["-c", prelude], {
    encoding: "utf8",
    env: { PATH: `${bin}:/usr/bin:/bin`, HOME: home, ...env },
  });
}

function stubBin(dir) {
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const log = join(dir, "calls.log");
  for (const name of ["git", "docker"]) {
    writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> "${log}"\nexit 0\n`);
    chmodSync(join(bin, name), 0o755);
  }
  return { bin, log };
}

test("the generator carries the Vito/Cezar section only for the cezar target", () => {
  const dir = mkdtempSync(join(tmpdir(), "hp-"));
  const { bin } = stubBin(dir);
  const out = runFns({ target: "tui", home: dir, bin });
  assert.equal(out.status, 0);
  assert.equal(out.stdout, "");
  assert.match(text, /\[ "\$target" = cezar \] && printf '## Vito\/Cezar/);
  assert.match(text, /\. "\$here\/hp-cezar\.sh"/);
  assert.match(text, /"vito_cezar":%s/);
});

test("the static section answers what clone is, where, and what refers to it", () => {
  const dir = mkdtempSync(join(tmpdir(), "hp-"));
  const { bin } = stubBin(dir);
  const out = runFns({ home: dir, bin, env: { HP_NO_PROBE: "1" } });
  assert.equal(out.status, 0, out.stderr);
  const s = out.stdout;
  assert.match(s, /What `clone` is/);
  assert.ok(s.includes(`~/${WORK_DIRNAME}/<repo name>/clone`));
  assert.ok(s.includes(`${WORK_TARGET}/<repo name>`));
  assert.equal(workPath("/Users/m/app"), `${WORK_TARGET}/app`);
  for (const lit of [WORK_DIRNAME, WORK_TARGET, SEED_TARGET, "refs/vito/*", "refs/vito/wip", "refs/vito/agent/*", "cloneDir", "basename(resolve(<repo arg>))"]) {
    assert.ok(s.includes(lit), `static section names ${lit}`);
  }
  assert.ok(s.includes(`${LAUNCHER_COMMAND.replace("launch.sh", "")}launch.sh start`));
  for (const lit of ["launch.sh take", "cezar.sh {start|stop|restart|status|attach}", "vito-proxy-<run id>", "vito-cezar-<run id>", "vito-cezar-pub-<run id>", "~/.cezar/cockpit", "~/.cezar/secrets", "vito/cezar-launch/README.md"]) {
    assert.ok(s.includes(lit), `static section names ${lit}`);
  }
  assert.ok(!s.includes('"'), "no double quotes that would break the JSON writer");
  assert.match(s, /Live probes: skipped/);
});

test("HP_NO_PROBE=1 runs no git or docker", () => {
  const dir = mkdtempSync(join(tmpdir(), "hp-"));
  const { bin, log } = stubBin(dir);
  mkdirSync(join(dir, "cezar-work", "demo", "clone", ".git"), { recursive: true });
  runFns({ home: dir, bin, env: { HP_NO_PROBE: "1" } });
  assert.equal(existsSync(log), false);
});

test("probes report names, booleans and shas only, never URLs", () => {
  const dir = mkdtempSync(join(tmpdir(), "hp-"));
  const { bin, log } = stubBin(dir);
  mkdirSync(join(dir, "cezar-work", "demo", "clone", ".git"), { recursive: true });
  mkdirSync(join(dir, "cezar-work", "bad name"), { recursive: true });
  const out = runFns({ home: dir, bin });
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /~\/cezar-work\/demo: clone exists, branch , tracked edits: no, refs\/vito: none/);
  assert.ok(!out.stdout.includes("bad name"));
  const calls = readFileSync(log, "utf8");
  assert.match(calls, /git -C .*demo\/clone rev-parse --abbrev-ref HEAD/);
  assert.match(calls, /docker ps -a --filter name=vito-/);
  assert.ok(!/remote|get-url|config/.test(calls), "no remote or config reads");
});
