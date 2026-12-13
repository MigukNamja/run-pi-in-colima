import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { cleanEnv } from "./cezarenv.mjs";
import { NODE_OPTIONS_REPORTER_RE } from "../.github/scripts/suite-guard.mjs";

const SUITES = ["cezargate/cezargate-enospc", "cezargate/cezargate-suitelogs", "cezargate/cezargate-trustedgate", "cezargate/cezargate-trustedsrc", "cezarrepair"];

test("cleanEnv drops every CEZAR_ variable and keeps the rest and the extras", () => {
  process.env.CEZAR_ROOT = "/x";
  process.env.CEZAR_GATE_TMP_RESOLVED = "/y";
  const env = cleanEnv({ CEZAR_ROOT: "/fixture" });
  assert.equal(env.CEZAR_ROOT, "/fixture");
  assert.equal(env.CEZAR_GATE_TMP_RESOLVED, undefined);
  assert.equal(env.PATH, process.env.PATH);
});

test("cleanEnv drops the run's CEZ_ variables, so a gate under test never writes into the real run log", () => {
  process.env.CEZ_WORKTREE = "/w";
  process.env.CEZ_RUN_ID = "r";
  const env = cleanEnv();
  assert.equal(env.CEZ_WORKTREE, undefined);
  assert.equal(env.CEZ_RUN_ID, undefined);
});

test("cleanEnv points the slot queue at a private directory, so a suite never queues behind the host's real runs", () => {
  const env = cleanEnv();
  assert.ok(env.CEZAR_SLOT_DIR && !env.CEZAR_SLOT_DIR.endsWith("/cezar-slots"));
  assert.equal(cleanEnv().CEZAR_SLOT_DIR, env.CEZAR_SLOT_DIR);
  assert.equal(cleanEnv({ CEZAR_SLOT_DIR: "/d" }).CEZAR_SLOT_DIR, "/d");
});

test("cleanEnv pins an idle load so a fixture's result never depends on the host it runs on", () => {
  const env = cleanEnv();
  assert.ok(readFileSync(env.CEZAR_PSI_FILE, "utf8").startsWith("some avg10=0.00"));
  assert.equal(readFileSync(env.CEZAR_LOADAVG_FILE, "utf8").trim(), "0.00 0.00 0.00 1/1 1");
  assert.equal(cleanEnv().CEZAR_PSI_FILE, env.CEZAR_PSI_FILE);
});

test("the gate and repair suites pass with the gate's variables exported", () => {
  const leaked = { CEZAR_ROOT: process.cwd(), CEZAR_GATE_TMP: "/nonexistent/leak", CEZAR_GATE_STATE_TMP: "/nonexistent/leak", CEZAR_GATE_TMP_RESOLVED: "/nonexistent/leak" };
  const env = { ...cleanEnv(leaked), NODE_TEST_CONTEXT: undefined };
  env.NODE_OPTIONS = (env.NODE_OPTIONS ?? "").replace(NODE_OPTIONS_REPORTER_RE, "").trim();
  const r = spawnSync("node", ["--test", "--test-reporter=tap", "--test-reporter-destination=stdout", ...SUITES.map((s) => `guards/${s}.test.mjs`)], { encoding: "utf8", env });
  assert.match(r.stdout, /# tests [1-9]/);
  assert.equal(r.status, 0, r.stdout.split("\n").filter((l) => /not ok/.test(l)).slice(0, 20).join("\n"));
});

test("the gate launches the suite and verify without CEZAR_ROOT", () => {
  const src = readFileSync("vito/cezar/cezar-gate.sh", "utf8");
  assert.match(src, /gate_suite_env\(\) \{[^}]*env -u CEZAR_ROOT/);
  for (const cmd of ["verify-local.sh --only", "npm run verify", "suite-guard.mjs"]) {
    const line = src.split("\n").find((l) => l.includes(cmd));
    assert.match(line, /gate_suite_env /, cmd);
  }
});
