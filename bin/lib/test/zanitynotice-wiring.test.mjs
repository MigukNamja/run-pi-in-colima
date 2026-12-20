/**
 * Seam: bin/lib/test/zanitynotice-wiring.test.mjs — the four starts (#1351): bare bin/afk.sh and
 * bin/tui.sh, and their rendered slice templates, all source the notice module and print from the
 * cache without waiting on a network; the backgrounded refresh is waited for and reaped before
 * the start returns; the sandbox ship manifest carries the module; and the cockpit's repo-setup
 * half reports beside the tool census.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { CACHE_REL, GH_STUB, MODULE, now, harness, logLines, noticeLine } from "./zanitynotice-helpers.mjs";
import { seedReleaseCache } from "./releasecheckcache.mjs";
import { BASH, ROOT } from "./gitleakspin-helpers.mjs";
import { spawnSync } from "node:child_process";
import { spawnBackstopMs } from "../../../harness/lib/spawnbackstop.mjs";

const rel = (p) => resolve(ROOT, p);
const read = (p) => readFileSync(p, "utf8");
const BLOCK = [
  "source bin/lib/zanitynotice.sh 2>/dev/null \\",
  "  || warn \"bin/lib/zanitynotice.sh could not be sourced — this launch runs without the zanity notice.\"",
  "if command -v zanitynotice >/dev/null 2>&1; then",
  "  zanitynotice",
  "  ( ZANITY_PIN_ALLOW_FETCH=1 zanitynotice_refresh ) </dev/null >/dev/null 2>&1 &",
  "fi",
];

const REAP_BLOCK = [...BLOCK.slice(0, 5), 'printf "%s" "$!" > refresh.pid', ...BLOCK.slice(5), 'wait "$(cat refresh.pid)"'].join("\n");

const SLOW_GH_STUB = [
  "#!/usr/bin/env bash",
  'case "$1 $2" in',
  '  "auth status") exit 0 ;;',
  '  *"releases/latest"*) sleep 2 ;;',
  "esac",
  'printf \'%s\\n\' "$*" >> "${ZC_GH_LOG:?}"',
  'case "$1 $2" in',
  '  *"releases/latest"*) printf \'%s\\n\' "v0.8.0" ;;',
  "esac",
  "",
].join("\n");

test("#2248 every start sources the shared prelude, which carries the notice block and refreshes off the critical path", () => {
  const starts = ["bin/afk.sh", "bin/tui.sh", "bin/lib/slice/tpl/afk.sh.tpl", "bin/lib/slice/tpl/tui.sh.tpl"];
  for (const start of starts) {
    const src = read(rel(start));
    assert.ok(src.includes("source bin/lib/launcherprelude.sh"), `${start} must source the shared launch prelude`);
  }
  const src = read(rel("bin/lib/launcherprelude.sh"));
  for (const line of BLOCK) {
    assert.ok(src.includes(line), `bin/lib/launcherprelude.sh is missing \`${line}\``);
  }
  const at = src.indexOf("source bin/lib/zanitynotice.sh");
  const refresh = src.indexOf("zanitynotice_refresh ) </dev/null >/dev/null 2>&1 &", at);
  assert.ok(refresh > at, "the prelude must background the refresh instead of running it inline");
  assert.doesNotMatch(src, /zanitynotice_report|zanitynotice_refresh\n/, "the prelude refreshes in the background, so a start is never held for the network");
});

test("#1351 the module ships to the sandboxes, so a built slice can print the notice too", () => {
  const manifest = read(rel("bin/lib/slice/shipmanifest.sh"));
  assert.ok(manifest.includes('"bin/lib/zanitynotice.sh"'), "the ship manifest does not carry bin/lib/zanitynotice.sh");
  assert.equal(existsSync(MODULE), true, "the shipped module is missing from bin/lib");
});

test("#1351 the cockpit's repo setup reports beside the tool census, and never fails the setup", () => {
  const install = read(rel("vito/cezar/install.sh"));
  assert.ok(install.includes('. "$VITO_ROOT/bin/lib/zanitynotice.sh"'), "install.sh never sources the notice module");
  const checks = install.slice(install.indexOf("run_checks() {"), install.indexOf("run_checks() {") + 400);
  assert.match(checks, /ZANITY_MANIFEST="\$TARGET\/vito\/cezar\/lib\/tools\.list" zanitynotice_report \|\| echo "install: the zanity notice report did not run" >&2/, "the report must read the target's manifest and name the consequence of its failure, not mask it");
});

test("#1351 a start whose cache says newer prints one line and touches no socket", () => {
  const h = harness({ stubs: [["gh", GH_STUB]], cache: { attempt: now(), latest: "v0.8.0" } });
  try {
    const r = spawnSync(BASH, ["-c", REAP_BLOCK], { encoding: "utf8", cwd: h.dir, env: h.env(), timeout: spawnBackstopMs() });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, `${noticeLine("0.7.1", "v0.8.0")}\n`, `the start's own stdout carries the one line; got:\n${r.stdout}`);
    assert.deepEqual(logLines(h.ghLog, "releases/latest"), [], "a start with a fresh cache makes no call");
  } finally {
    h.cleanup();
  }
});

test("#2208 the backgrounded refresh outlives the start's shell unless the block waits for it", () => {
  const h = harness({ stubs: [["gh", SLOW_GH_STUB]], cache: { attempt: now() - 100000, latest: "v0.8.0" } });
  try {
    const r = spawnSync(BASH, ["-c", REAP_BLOCK], { encoding: "utf8", cwd: h.dir, env: h.env(), timeout: spawnBackstopMs() });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(logLines(h.ghLog, "releases/latest"), ["api repos/benomahony/zanity/releases/latest --jq .tag_name"], "the slow refresh must have completed before the start returned");
    const pid = Number(readFileSync(join(h.dir, "refresh.pid"), "utf8").trim());
    assert.ok(pid > 0, "the block never recorded the backgrounded job's pid");
    assert.throws(() => process.kill(pid, 0), `pid ${pid} is still alive after the start returned — the refresh subshell leaks as an orphan instead of being reaped`);
  } finally {
    h.cleanup();
  }
});

test("#1351 the module writes its cache where the launchers' gitignore already covers it", () => {
  const h = harness();
  try {
    seedReleaseCache(h.cachePath, now(), "v0.8.0");
    assert.equal(h.run("zanitynotice_cache_file; echo").stdout.trim(), CACHE_REL);
  } finally {
    h.cleanup();
  }
});

test("#1351 the cache is machine-local: the tracked gitignore and both slice generators cover it", () => {
  const lines = read(rel(".sandcastle/.gitignore")).split("\n");
  for (const line of [".zanity-release-check", ".zanity-release-check.tmp.*"]) {
    assert.ok(lines.includes(line), `the tracked .sandcastle/.gitignore ignores ${line} — an untracked cache dirties every tree`);
  }
  for (const gen of ["bin/lib/slice/afkslicelib/stageextras.sh", "bin/lib/slice/interactiveslicelib/renderdocker.sh"]) {
    assert.ok(read(rel(gen)).includes("'.zanity-release-check'"), `${gen} appends the cache to generated .gitignores`);
  }
});