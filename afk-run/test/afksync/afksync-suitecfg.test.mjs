import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  parseGitVersion,
  findBash42,
  suiteBashRefusal,
  readSuitePass,
  writeSuitePass,
  suitePassPath,
  suiteGateMisconfigRefusal,
  defaultSuiteGate,
} from "../../src/afksync/afksync-suitecfg.mjs";

function tmp(t) {
  const dir = mkdtempSync(join(tmpdir(), "suitecfg-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function fakeBash(dir, name, version) {
  const path = join(dir, name);
  writeFileSync(path, `#!/bin/sh\nprintf %s ${version}\n`);
  chmodSync(path, 0o755);
  return path;
}

test("parseGitVersion reads three-part, two-part, garbage and null", () => {
  assert.deepEqual(parseGitVersion("git version 2.39.5"), [2, 39, 5]);
  assert.deepEqual(parseGitVersion("4.2"), [4, 2, 0]);
  assert.equal(parseGitVersion("garbage"), null);
  assert.equal(parseGitVersion(null), null);
});

test("findBash42 returns a qualifying BASHCOV_BASH candidate with its version", (t) => {
  const path = fakeBash(tmp(t), "newbash", "5.2");
  assert.deepEqual(findBash42({ BASHCOV_BASH: path }), { path, version: "5.2" });
});

test("findBash42 skips a too-old candidate and a missing path in favour of a later one", (t) => {
  const dir = tmp(t);
  const old = fakeBash(dir, "oldbash", "3.2");
  fakeBash(dir, "bash", "4.4");
  const prior = process.env.PATH;
  t.after(() => { process.env.PATH = prior; });
  process.env.PATH = dir;
  const missing = join(dir, "absent", "bash");
  assert.equal(findBash42({ BASHCOV_BASH: missing }).path === missing, false);
  if (existsSync("/opt/homebrew/bin/bash") || existsSync("/usr/local/bin/bash")) {
    t.skip("a host bash candidate exists");
    return;
  }
  assert.deepEqual(findBash42({ BASHCOV_BASH: old }), { path: "bash", version: "4.4" });
});

test("findBash42 with no qualifying candidate returns path null and the first version seen", (t) => {
  if (existsSync("/opt/homebrew/bin/bash") || existsSync("/usr/local/bin/bash")) {
    t.skip("a host bash candidate exists");
    return;
  }
  const dir = tmp(t);
  const old = fakeBash(dir, "oldbash", "3.2");
  fakeBash(dir, "bash", "3.1");
  const prior = process.env.PATH;
  t.after(() => { process.env.PATH = prior; });
  process.env.PATH = dir;
  assert.deepEqual(findBash42({ BASHCOV_BASH: old }), { path: null, version: "3.2" });
});

test("findBash42 probes a candidate listed twice only once", (t) => {
  if (existsSync("/opt/homebrew/bin/bash") || existsSync("/usr/local/bin/bash")) {
    t.skip("a host bash candidate exists");
    return;
  }
  const dir = tmp(t);
  const log = join(dir, "calls");
  const path = join(dir, "bash");
  writeFileSync(path, `#!/bin/sh\necho x >> ${log}\nprintf %s 3.2\n`);
  chmodSync(path, 0o755);
  const prior = process.env.PATH;
  t.after(() => { process.env.PATH = prior; });
  process.env.PATH = dir;
  assert.deepEqual(findBash42({ BASHCOV_BASH: "bash" }), { path: null, version: "3.2" });
  assert.equal(readFileSync(log, "utf8").trim().split("\n").length, 1);
});

test("suiteBashRefusal accepts a qualifying override and refuses an old one", () => {
  assert.equal(suiteBashRefusal({ bashVersion: "5.1" }), null);
  const refusal = suiteBashRefusal({ bashVersion: "3.2" });
  assert.equal(refusal.kind, "capability");
  assert.match(refusal.detail, /3\.2/);
  assert.match(refusal.repair, /first candidate reports 3\.2/);
});

test("suitePass round-trips, leaves no tmp file, and reads null when missing or corrupt", (t) => {
  const root = tmp(t);
  assert.equal(readSuitePass(root), null);
  const rec = { sha: "abc", at: 1 };
  writeSuitePass(root, rec);
  assert.deepEqual(readSuitePass(root), rec);
  assert.deepEqual(readdirSync(join(root, ".sandcastle")).filter((f) => f.endsWith(".tmp")), []);
  writeFileSync(suitePassPath(root), "{not json");
  assert.equal(readSuitePass(root), null);
  writeFileSync(suitePassPath(root), "42");
  assert.equal(readSuitePass(root), null);
});

test("suiteGateMisconfigRefusal passes a gate with a test command and refuses one without", () => {
  assert.equal(suiteGateMisconfigRefusal({ testArgv: ["npm", "test"] }), null);
  for (const gate of [{ testArgv: [] }, {}]) {
    const refusal = suiteGateMisconfigRefusal(gate);
    assert.equal(refusal.kind, "suite");
    assert.equal(refusal.detail, "suite gate misconfigured");
  }
});

test("defaultSuiteGate reads AFK_TEST_TIMEOUT_SECS and defaults to 900", () => {
  assert.equal(defaultSuiteGate({ AFK_TEST_TIMEOUT_SECS: "90" }).timeoutSecs, 90);
  for (const bad of ["0", "-5", "soon", ""]) {
    assert.equal(defaultSuiteGate({ AFK_TEST_TIMEOUT_SECS: bad }).timeoutSecs, 900);
  }
  assert.equal(defaultSuiteGate({}).timeoutSecs, 900);
  assert.deepEqual(defaultSuiteGate({}).testArgv, ["npm", "run", "verify", "--", "--all", "--strict"]);
});
