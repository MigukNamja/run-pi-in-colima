import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { REAL_FIXTURES, ROOT, get, listen, makeSteward, stubSupervisor } from "./cockpit-fixture.mjs";

test("#517 GET /api/v1/providers/status answers pi from the steward's start preflight, never the captured fixture", async () => {
  const steward = makeSteward();
  try {
    const base = await listen(steward);
    const res = await get(base, "/api/v1/providers/status");
    assert.equal(res.status, 200);
    const body = JSON.parse(res.text);
    const fixtureBody = JSON.parse(readFileSync(join(REAL_FIXTURES, "api", "GET_v1_providers_status.json"), "utf8"));
    assert.notEqual(res.text, JSON.stringify(fixtureBody), "the live answer must not be the captured 11-runner lie");
    assert.deepEqual(body, { providers: [{ provider: "pi", status: "connected", enabled: true }] });
    assert.ok(!Object.hasOwn(body.providers[0], "hint"), "a ready pi row carries no hint");
  } finally {
    await steward.close();
  }
});

test("#517 a refused preflight disconnects pi and carries the reason a real start would refuse with", async () => {
  const refused = {
    ...stubSupervisor(),
    startReadiness: () => ({ ok: false, reason: "ERROR: /repo/.sandcastle/models.json missing — run bin/init-repo.sh to provision" }),
  };
  const steward = makeSteward({ supervisor: refused });
  try {
    const base = await listen(steward);
    const res = await get(base, "/api/v1/providers/status");
    assert.equal(res.status, 200, "a refused preflight is an answer, not an error — the row says why");
    const body = JSON.parse(res.text);
    assert.deepEqual(body, {
      providers: [{
        provider: "pi",
        status: "disconnected",
        enabled: true,
        hint: "ERROR: /repo/.sandcastle/models.json missing — run bin/init-repo.sh to provision",
      }],
    });
  } finally {
    await steward.close();
  }
});

test("#516 precedence: GET /api/v1/health is the live steward answer, never the captured fixture", async () => {
  const steward = makeSteward();
  try {
    const base = await listen(steward);
    const res = await get(base, "/api/v1/health");
    assert.equal(res.status, 200);
    const body = JSON.parse(res.text);
    const fixtureBody = JSON.parse(readFileSync(join(REAL_FIXTURES, "api", "GET_v1_health.json"), "utf8"));
    assert.notEqual(res.text, JSON.stringify(fixtureBody), "the live health must not be the fixture bytes");
    assert.equal(body.repoRoot, ROOT, "the live health names the real repo root, not the capture's /workspace/vito");
    assert.equal(body.defaultRunner, "pi");
    assert.equal(body.bootProject, "default");
    assert.deepEqual(body.projects, [{ id: "default", name: "default" }]);
    assert.equal(body.steward.pid, process.pid, "the live health carries the steward's pid");
    assert.equal(typeof body.steward.uptimeSeconds, "number");
    assert.ok(/^[0-9a-f-]{36}$/.test(body.runtimeId), "runtimeId is a uuid minted per boot");
    assert.equal(body.activeRunId, null);
    assert.equal(body.capabilities.singleProject, true);
    const fixtureKeys = new Set(Object.keys(fixtureBody));
    for (const key of ["repoRoot", "repo", "checks", "defaultRunner", "capabilities", "projects", "bootProject", "runtimeId", "version", "forge"]) {
      assert.ok(Object.hasOwn(body, key), `live health must carry the captured key '${key}'`);
    }
    const resScoped = await get(base, "/api/v1/workspace/health");
    assert.equal(resScoped.status, 200);
    assert.deepEqual(JSON.parse(resScoped.text).steward, body.steward, "the workspace-scoped health probe gets the same live steward");
  } finally {
    await steward.close();
  }
});

test("#516 precedence: an injected failing live route answers its error and never falls through to the captured corpus", async () => {
  const failing = {
    ...stubSupervisor(),
    get activeRunId() {
      throw new Error("injected live-route failure");
    },
  };
  const steward = makeSteward({ supervisor: failing });
  try {
    const base = await listen(steward);
    const res = await get(base, "/api/v1/health");
    assert.equal(res.status, 500);
    const body = JSON.parse(res.text);
    assert.match(body.error, /injected live-route failure/);
    const captured = readFileSync(join(REAL_FIXTURES, "api", "GET_v1_health.json"));
    assert.ok(!res.raw.equals(captured), "a failed live route must never degrade into the captured body");
    assert.notEqual(res.status, 200, "a failed live route must not answer the fixture's status either");
  } finally {
    await steward.close();
  }
});

test("#516 precedence: GET /api/v1/config is Vito's defaults, never the captured fixture", async () => {
  const steward = makeSteward();
  try {
    const base = await listen(steward);
    const res = await get(base, "/api/v1/config");
    assert.equal(res.status, 200);
    const body = JSON.parse(res.text);
    const fixtureBody = JSON.parse(readFileSync(join(REAL_FIXTURES, "api", "GET_v1_config.json"), "utf8"));
    assert.notEqual(res.text, JSON.stringify(fixtureBody));
    assert.equal(body.defaultRunner, "pi");
    assert.notEqual(fixtureBody.defaultRunner, "pi", "the captured config must differ so this test means something");
    assert.equal(body.baseBranch, "main");
    assert.equal(body.maxParallel, 1);
    assert.equal(body.taskWorkspace, "worktree");
    assert.deepEqual(body.defaultModels, { pi: "greenpt/glm-5.3-flash" }, "#518: the pill preselects the shared spawn default");
    assert.deepEqual(body.requiredChecks, []);
    assert.equal(body.modelsLocked, false);
  } finally {
    await steward.close();
  }
});
