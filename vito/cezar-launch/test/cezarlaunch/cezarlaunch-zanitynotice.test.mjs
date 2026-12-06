/**
 * Seam: vito/cezar-launch/test/cezarlaunch/cezarlaunch-zanitynotice.test.mjs — the cockpit half of
 * #1351: `vito start` runs install.sh at every start, so the zanity notice rides that report — one
 * line when a newer release exists, silence on every failure, and no start is held or refused for
 * the network.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..", "..", "..", "..");
const INSTALL = join(ROOT, "vito/cezar/install.sh");
const PINNED = /^zanity\|binary\|([^|]+)\|/m.exec(readFileSync(join(ROOT, "vito/cezar/lib/tools.list"), "utf8"))[1];
const GITLEAKS = /^GITLEAKS_VERSION=(\S+)$/m.exec(readFileSync(join(ROOT, "bin/lib/gitleakspin.sh"), "utf8"))[1];
const noticeLines = (out) => out.split("\n").filter((l) => l.startsWith("zanity update available"));
const report = (out) => out.split("\n").filter((l) => !/^ok\s+memory\s/.test(l)).join("\n");
const noticeLine = (latest) => `zanity update available: ${PINNED} -> ${latest.replace(/^v/, "")} (pinned in tools.list)`;

function stub(dir, name, body) {
  const file = join(dir, name);
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
}

const GH = [
  'case "$1 $2" in',
  '  "auth status") exit "${GH_AUTH_EXIT:-0}" ;;',
  '  *"releases/latest"*)',
  '    case "${ZC_MODE:-answer}" in',
  "      hang) sleep 30 ;;",
  "      fail) exit 1 ;;",
  '      *) printf \'%s\\n\' "${ZC_TAG:-v9.9.9}" ;;',
  "    esac ;;",
  "esac",
].join("\n");

const CURL = ['case "${ZC_MODE:-answer}" in', "  dead) exit 7 ;;", "  *) exit 7 ;;", "esac"].join("\n");

/**
 * A start against this very tree in --check mode (which writes nothing), with a stubbed tool dir
 * so every probe answers and the run's own status says whether the notice disturbed it.
 */
function start({ tag = "v9.9.9", age = 0, cached = true, stubs = [["gh", GH], ["curl", CURL]], env = {} } = {}) {
  const base = mkdtempSync(join(tmpdir(), "cezarlaunch-zanity-"));
  const bin = join(base, "bin");
  mkdirSync(bin, { recursive: true });
  for (const [name, body] of stubs) stub(bin, name, body);
  for (const t of ["gitleaks", "repowise", "jq", "git", "node", "npm", "rg", "fd", "zanity", "pi", "dpkg-query", "esbuild", "depcruise", "curl"]) {
    if (!stubs.some(([n]) => n === t)) stub(bin, t, `echo ${t} 0.0.0`);
  }
  const cache = join(base, "zanity-check");
  const meminfo = join(base, "meminfo");
  writeFileSync(meminfo, "MemAvailable:    5000000 kB\n");
  mkdirSync(join(base, ".sandcastle"), { recursive: true });
  const attempt = `attempt=${Math.floor(Date.now() / 1000) - age}\n`;
  writeFileSync(cache, attempt + (cached ? `latest=${tag}\n` : ""));
  const r = spawnSync("/bin/bash", [INSTALL, "--check", ROOT], {
    encoding: "utf8",
    cwd: base,
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, CEZAR_BIN_DIR: bin, ZANITY_PIN_CACHE: cache, CEZAR_MEMINFO: meminfo, ZC_TAG: tag, ...env },
    timeout: 120000,
  });
  return { ...r, base, cleanup: () => rmSync(base, { recursive: true, force: true }) };
}

test("#1351 a cockpit start prints the notice beside the report, and the start's verdict is untouched", () => {
  const quiet = start({ tag: `v${PINNED}` });
  const loud = start({ tag: "v9.9.9" });
  try {
    assert.equal(loud.status, quiet.status, `the notice changes the exit status: ${loud.status} vs ${quiet.status}`);
    assert.deepEqual(noticeLines(quiet.stdout), [], `an up-to-date pin prints no notice; got:\n${quiet.stdout}`);
    assert.deepEqual(noticeLines(loud.stdout), [noticeLine("v9.9.9")], `the newer release prints exactly one line; got:\n${loud.stdout}`);
    assert.equal(report(loud.stdout.replace(`${noticeLine("v9.9.9")}\n`, "")), report(quiet.stdout), "the notice is the only difference in the report");
  } finally {
    quiet.cleanup();
    loud.cleanup();
  }
});

test("#1351 a start with no egress prints nothing and says nothing on stderr", () => {
  const r = start({ age: 200000, cached: false, env: { GH_AUTH_EXIT: "1" } });
  try {
    assert.equal(noticeLines(r.stdout).length, 0, `no egress means no claim; got:\n${r.stdout}`);
    assert.equal(r.stderr.includes("zanity"), false, `the failure is not reported; stderr:\n${r.stderr}`);
  } finally {
    r.cleanup();
  }
});

test("#1351 a start whose network hangs still finishes: the bounded fetch kills the call", () => {
  const started = Date.now();
  const r = start({ age: 200000, cached: false, env: { ZC_MODE: "hang", ZANITY_PIN_FETCH_TIMEOUT: "1" } });
  try {
    const took = Date.now() - started;
    assert.equal(noticeLines(r.stdout).length, 0, `a hung call says nothing; got:\n${r.stdout}`);
    assert.ok(took < 60000, `the start took ${took}ms — the notice must not hold it`);
  } finally {
    r.cleanup();
  }
});