import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  parseGitVersion,
  versionAtLeast,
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
  writeFileSync(path, `#!/bin/sh\nprintf %s ${version}\n`, { mode: 0o755 });
  return path;
}

const SUITECFG_SRC = fileURLToPath(new URL("../../src/afksync/afksync-suitecfg.mjs", import.meta.url));
const hostBashPresent = () => existsSync("/opt/homebrew/bin/bash") || existsSync("/usr/local/bin/bash");

function bashProbe(dir, expr) {
  const script = `import { findBash42, suiteBashRefusal } from ${JSON.stringify(pathToFileURL(SUITECFG_SRC).href)};\nconsole.log(JSON.stringify(${expr}));`;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", env: { ...process.env, PATH: dir } });
  assert.equal(child.status, 0, child.stderr);
  return JSON.parse(child.stdout);
}

test("parseGitVersion reads three-part, two-part, garbage and null", () => {
  assert.deepEqual(parseGitVersion("git version 2.39.5"), [2, 39, 5]);
  assert.deepEqual(parseGitVersion("4.2"), [4, 2, 0]);
  assert.equal(parseGitVersion("garbage"), null);
  assert.equal(parseGitVersion(null), null);
});

test("versionAtLeast compares each component, treats equal as passing and unparseable as refusing", () => {
  assert.equal(versionAtLeast("2.38.0", "2.38.0"), true);
  assert.equal(versionAtLeast("2.38.1", "2.38.0"), true);
  assert.equal(versionAtLeast("2.37.9", "2.38.0"), false);
  assert.equal(versionAtLeast("3.0", "2.99.9"), true);
  assert.equal(versionAtLeast("4.1", "4.2"), false);
  assert.equal(versionAtLeast("git version 2.39.5"), true);
  assert.equal(versionAtLeast("junk", "2.0"), false);
  assert.equal(versionAtLeast("2.0", "junk"), false);
  assert.equal(versionAtLeast(undefined), false);
});

test("findBash42 returns a qualifying BASHCOV_BASH candidate with its version", (t) => {
  const path = fakeBash(tmp(t), "newbash", "5.2");
  assert.deepEqual(findBash42({ BASHCOV_BASH: path }), { path, version: "5.2" });
});

test("findBash42 skips a too-old candidate and a missing path in favour of a later one", (t) => {
  if (hostBashPresent()) {
    t.skip("a host bash candidate exists");
    return;
  }
  const dir = tmp(t);
  const old = fakeBash(dir, "oldbash", "3.2");
  fakeBash(dir, "bash", "4.4");
  const missing = join(dir, "absent", "bash");
  const found = bashProbe(dir, `findBash42({ BASHCOV_BASH: ${JSON.stringify(missing)} })`);
  assert.equal(found.path === missing, false);
  assert.deepEqual(found, { path: "bash", version: "4.4" });
});

test("findBash42 with no qualifying candidate returns path null and the first version seen", (t) => {
  if (hostBashPresent()) {
    t.skip("a host bash candidate exists");
    return;
  }
  const dir = tmp(t);
  const old = fakeBash(dir, "oldbash", "3.2");
  fakeBash(dir, "bash", "3.1");
  assert.deepEqual(bashProbe(dir, `findBash42({ BASHCOV_BASH: ${JSON.stringify(old)} })`), { path: null, version: "3.2" });
});

test("findBash42 probes a candidate listed twice only once", (t) => {
  if (hostBashPresent()) {
    t.skip("a host bash candidate exists");
    return;
  }
  const dir = tmp(t);
  const log = join(dir, "calls");
  const path = join(dir, "bash");
  writeFileSync(path, `#!/bin/sh\necho x >> ${log}\nprintf %s 3.2\n`, { mode: 0o755 });
  assert.deepEqual(bashProbe(dir, `findBash42({ BASHCOV_BASH: "bash" })`), { path: null, version: "3.2" });
  assert.equal(readFileSync(log, "utf8").trim().split("\n").length, 1);
});

test("suiteBashRefusal accepts a qualifying override and refuses an old one", () => {
  assert.equal(suiteBashRefusal({ bashVersion: "5.1" }), null);
  const refusal = suiteBashRefusal({ bashVersion: "3.2" });
  assert.equal(refusal.kind, "capability");
  assert.match(refusal.detail, /3\.2/);
  assert.match(refusal.repair, /first candidate reports 3\.2/);
});

test("suiteBashRefusal without an override reports none found, or passes on a qualifying BASHCOV_BASH", (t) => {
  const path = fakeBash(tmp(t), "newbash", "5.2");
  assert.equal(suiteBashRefusal({}, { BASHCOV_BASH: path }), null);
  assert.equal(suiteBashRefusal(undefined, { BASHCOV_BASH: path }), null);
  if (hostBashPresent()) {
    t.skip("a host bash candidate exists");
    return;
  }
  const refusal = bashProbe(tmp(t), `suiteBashRefusal({}, {})`);
  assert.equal(refusal.detail, "bash too old for the suite gate: none found");
  assert.doesNotMatch(refusal.repair, /first candidate reports/);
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
