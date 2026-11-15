import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StewardHttpError, Supervisor, missingModelsMessage, preflightOrchestrator, tailChars } from "../src/supervisor.mjs";
import { makeSetup, waitFor } from "./supervisor-fixture.mjs";

test("a child that dies without a record leaves its stderr tail as the failure", async () => {
  const { supervisor, exits } = makeSetup({ mode: "fail" });
  const id = supervisor.start("doomed");
  await waitFor(() => exits.length === 1, "the child to exit");
  assert.equal(supervisor.activeRunId, null);
  assert.match(supervisor.failureFor(id), /orchestrator exploded/);
});

test("a child that dies after writing a record stashes nothing", async () => {
  const { supervisor } = makeSetup({ mode: "ok" });
  const id = supervisor.start("fine");
  await waitFor(() => !supervisor.activeRunId, "the child to exit");
  assert.equal(supervisor.failureFor(id), null);
});

test("preflightOrchestrator demands the models file and passes verbatim refusals", () => {
  const repoRoot = mkdtempSync(join(tmpdir(), "steward-pf-"));
  assert.throws(() => preflightOrchestrator({ repoRoot }), (e) => {
    assert.equal(e.status, 503);
    assert.equal(e.message, missingModelsMessage(join(repoRoot, ".sandcastle", "models.json")));
    return true;
  });
  mkdirSync(join(repoRoot, ".sandcastle"), { recursive: true });
  writeFileSync(join(repoRoot, ".sandcastle", "models.json"), "{}");
  preflightOrchestrator({ repoRoot });
  assert.throws(() => preflightOrchestrator({ repoRoot, command: "definitely-not-a-binary-xyz" }), (e) => {
    assert.equal(e.status, 503);
    assert.match(e.message, /is not available/);
    return true;
  });
});

test("#517 startReadiness answers ok when the injected preflight passes and carries the refusal's reason when it throws", () => {
  const refusing = new Supervisor({
    runsDir: mkdtempSync(join(tmpdir(), "steward-sup-")),
    spawnOnePath: "spawn-one.mjs",
    repoRoot: "/repo",
    command: "node",
    preflight: () => { throw new StewardHttpError(503, "ERROR: /repo/.sandcastle/models.json missing"); },
  });
  assert.deepEqual(refusing.startReadiness(), { ok: false, reason: "ERROR: /repo/.sandcastle/models.json missing" });
  const { supervisor } = makeSetup();
  assert.deepEqual(supervisor.startReadiness(), { ok: true });
});

test("tailChars keeps the last N characters", () => {
  assert.equal(tailChars("short", 10), "short");
  assert.equal(tailChars("abcdefghij", 3), "hij");
});
