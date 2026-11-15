import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REAL_FIXTURES, get, listen, makeSteward } from "./cockpit-fixture.mjs";

test("#516 mutations never read fixtures: POST to a fixture-only path is 501 and lands in the unmatched log", async () => {
  const logDir = mkdtempSync(join(tmpdir(), "cockpit-log-"));
  const logFile = join(logDir, "cockpit-unmatched.log");
  const steward = makeSteward({ unmatchedLog: logFile });
  try {
    const base = await listen(steward);
    const res = await get(base, "/api/v1/projects", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    assert.equal(res.status, 501, "a POST the table does not own is 501 — never the GET fixture's 200");
    const fixture = JSON.parse(readFileSync(join(REAL_FIXTURES, "api", "GET_v1_projects.json"), "utf8"));
    assert.notEqual(res.text, JSON.stringify(fixture));
    assert.match(JSON.parse(res.text).error, /not implemented: POST \/api\/v1\/projects/);
    const logged = readFileSync(logFile, "utf8");
    assert.match(logged, /POST \/api\/v1\/projects/);
  } finally {
    await steward.close();
    rmSync(logDir, { recursive: true, force: true });
  }
});

test("#516 anything else answers 404/501 naming method+path, logged to the unmatched log", async () => {
  const logDir = mkdtempSync(join(tmpdir(), "cockpit-log-"));
  const logFile = join(logDir, "cockpit-unmatched.log");
  const steward = makeSteward({ unmatchedLog: logFile });
  try {
    const base = await listen(steward);
    const missing = await get(base, "/api/v1/nope");
    assert.equal(missing.status, 404, "a captured 404 fixture outside the allowlist is still not served");
    assert.match(JSON.parse(missing.text).error, /no cockpit route: GET \/api\/v1\/nope/);
    const doomed = await get(base, "/api/v1/config", { method: "DELETE" });
    assert.equal(doomed.status, 501);
    assert.match(JSON.parse(doomed.text).error, /not implemented: DELETE \/api\/v1\/config/);
    const logged = readFileSync(logFile, "utf8");
    assert.match(logged, /GET \/api\/v1\/nope/);
    assert.match(logged, /DELETE \/api\/v1\/config/);
  } finally {
    await steward.close();
    rmSync(logDir, { recursive: true, force: true });
  }
});
