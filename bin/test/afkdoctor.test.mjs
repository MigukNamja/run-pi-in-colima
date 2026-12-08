/**
 * Seam: bin/afk-doctor.sh with its bin/lib/afkdoctorlib topic modules
 * (common, pin, launchd, cron, age+cache, resolve, probe, check, hook, wire) —
 * the scheduler doctor's owner suite. This entry keeps the ships-executable
 * pin and the opt-in E2E stanza; the topic siblings continue the family
 * (afkdoctor-helpers.mjs is the fixture-repo + spawn harness,
 * afkdoctor-state.mjs the scheduler-state fixtures): check, pin, blocked,
 * cache, wire, wirepick, preflight.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { execSync, spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnBackstopMs } from "../../harness/lib/spawnbackstop.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..");
const DOCTOR_SRC = join(ROOT, "bin", "afk-doctor.sh");

test("afk-doctor.sh ships executable and parses as bash 3.2-era bash", () => {
  assert.ok(statSync(DOCTOR_SRC).mode & 0o111, "bin/afk-doctor.sh must be executable");
  const r = spawnSync("bash", ["-n", DOCTOR_SRC], { encoding: "utf8" });
  assert.equal(r.status, 0, `bash -n must pass: ${r.stderr}`);
});

const E2E_SKIP = (() => {
  if (process.env.AFK_DOCTOR_E2E !== "1") {
    return "skip: opt-in only — set AFK_DOCTOR_E2E=1 on a scheduler host (the offline suites above cover the state machine; see test/e2e/host-wizard.sh for the manual pattern)";
  }
  const missing = [];
  try {
    execSync("command -v launchctl", { stdio: "ignore" });
  } catch {
    missing.push("launchctl");
  }
  try {
    execSync("command -v docker", { stdio: "ignore" });
  } catch {
    missing.push("docker");
  }
  if (missing.length) {
    return `skip: ${missing.join(" and ")} unavailable — the E2E stanza needs a real scheduler host with a running docker (colima)`;
  }
  return "";
})();

(E2E_SKIP ? test("the opt-in E2E stanza skips with a named reason and exit 0", { skip: E2E_SKIP }, () => {}) : test("the opt-in E2E stanza runs the real doctor against the real repo and honors the one-line contract", () => {
  const r = spawnSync("bash", [DOCTOR_SRC, "check"], {
    encoding: "utf8",
    cwd: ROOT,
    timeout: spawnBackstopMs(),
    env: { ...process.env, AFK_DOCTOR_E2E: undefined },
  });
  const lines = r.stdout.split("\n").filter((l) => l.trim() !== "");
  assert.equal(lines.length, 1, `the live doctor prints exactly one line, got: ${JSON.stringify(r.stdout)}`);
  assert.ok([0, 1].includes(r.status), `live check exits 0 or 1 (2 would mean this is not a scheduler host), got ${r.status}: ${lines[0]}`);
  assert.match(lines[0], /^(AFK queue OK|AFK QUEUE (DOWN|BLOCKED)) — /);
}));
