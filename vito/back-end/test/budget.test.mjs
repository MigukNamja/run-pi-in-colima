import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readItems } from "../src/promptbox-store.mjs";
import { budgetFromEnv, DEFAULT_BUDGET_MS } from "../src/supervisor-budget.mjs";
import { makeSetup, waitFor, existsSync } from "./supervisor-fixture.mjs";

test("budget defaults to 60 minutes and reads the env override", () => {
  assert.equal(DEFAULT_BUDGET_MS, 3600000);
  assert.equal(budgetFromEnv({}), 3600000);
  assert.equal(budgetFromEnv({ VITO_RUN_BUDGET_MINUTES: "2" }), 120000);
  assert.equal(budgetFromEnv({ VITO_RUN_BUDGET_MINUTES: "x" }), 3600000);
});

test("a run past its budget is stopped and surfaces a needs-you card", async () => {
  const { supervisor, runsDir } = makeSetup({ mode: "term-exit", budget: { budgetMs: 150, pumpMs: 20 } });
  const id = supervisor.start("runaway");
  await waitFor(() => readItems(runsDir, id).length > 0, "the budget card");
  const body = readItems(runsDir, id)[0].body;
  assert.equal(body.kind, "needs-you");
  assert.match(body.reason, /time budget/);
  assert.match(body.logTail, /fake child up/);
  assert.ok(body.nextStep);
  await waitFor(() => !supervisor.activeRunId, "the stopped child to exit");
  await supervisor.dispose();
});

test("a run within budget is untouched", async () => {
  const { supervisor, runsDir } = makeSetup({ mode: "term-exit", budget: { budgetMs: 60000, pumpMs: 20 } });
  const id = supervisor.start("steady");
  await waitFor(() => existsSync(join(runsDir, id, "record.json")), "the child to be up");
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(supervisor.activeRunId, id);
  assert.deepEqual(readItems(runsDir, id), []);
  await supervisor.dispose();
});

test("a waiting run holds no budget clock", async () => {
  const { supervisor, runsDir } = makeSetup({ mode: "term-exit", budget: { budgetMs: 1000, pumpMs: 20 } });
  const id = supervisor.start("asks a human");
  await waitFor(() => existsSync(join(runsDir, id, "pid")) && readFileSync(join(runsDir, id, "record.json"), "utf8").includes("running"), "the child to be up");
  writeFileSync(join(runsDir, id, "record.json"), JSON.stringify({ id, status: "waiting", task: "t" }));
  await new Promise((r) => setTimeout(r, 1400));
  assert.equal(supervisor.activeRunId, id);
  assert.deepEqual(readItems(runsDir, id), []);
  await supervisor.dispose();
});
