import { test } from "node:test";
import assert from "node:assert/strict";
import { StewardHttpError } from "../src/supervisor.mjs";
import { listen, makeSteward, post, recordingSupervisor } from "./runs-create-fixture.mjs";

test("#520 a minimal task starts a run through supervisor.start and answers the contract's id", async () => {
  const supervisor = recordingSupervisor();
  const steward = makeSteward(supervisor);
  try {
    const base = await listen(steward);
    const res = await post(base, { task: "  ship the cockpit  " });
    assert.equal(res.status, 201);
    assert.deepEqual(res.body, { id: "20261109-111111-run01" });
    assert.equal(supervisor.calls.length, 1);
    assert.equal(supervisor.calls[0].task, "ship the cockpit");
    assert.equal(supervisor.calls[0].model, undefined);
    assert.equal(supervisor.calls[0].base, undefined);
    assert.deepEqual(supervisor.calls[0].attachments, []);
  } finally {
    await steward.close();
  }
});

test("#520 model and baseBranch ride into the child's argv options", async () => {
  const supervisor = recordingSupervisor();
  const steward = makeSteward(supervisor);
  try {
    const base = await listen(steward);
    const res = await post(base, { task: "t", model: "greenpt/kimi-k3", baseBranch: "afk/staging" });
    assert.equal(res.status, 201);
    assert.equal(supervisor.calls[0].model, "greenpt/kimi-k3");
    assert.equal(supervisor.calls[0].base, "afk/staging");
  } finally {
    await steward.close();
  }
});

test("#520 the built-in workflow name is the accepted default; every other workflow, a skill, variants, dispatch, Ask and a foreign runner refuse with the field named", async () => {
  const supervisor = recordingSupervisor();
  const steward = makeSteward(supervisor);
  try {
    const base = await listen(steward);
    const accepted = await post(base, { task: "t", workflow: "quick-task", runner: "pi" });
    assert.equal(accepted.status, 201, "the composer's default body starts a run");
    for (const [body, field] of [
      [{ task: "t", workflow: "review-pr" }, /workflow 'review-pr' is not wired/],
      [{ task: "t", steps: [{ id: "task", skill: "triage" }] }, /steps \(skills\) are not wired/],
      [{ task: "t", variants: 3 }, /variants 3 is not wired/],
      [{ task: "t", variants: 0 }, /variants must be a positive integer/],
      [{ task: "t", variants: 2 }, /variants 2 is not wired/],
      [{ task: "t", dispatch: {} }, /dispatch is not wired/],
      [{ task: "t", readOnly: true }, /readOnly \(Ask\) is not wired/],
      [{ task: "t", runner: "claude" }, /runner 'claude' is not wired/],
    ]) {
      const res = await post(base, body);
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.match(res.body.error, field);
      assert.match(res.body.error, /run was not created|only 'pi'|positive integer/);
    }
    for (const [body, field] of [
      [{ task: "t", model: "" }, /model must be a non-empty string when given/],
      [{ task: "t", baseBranch: "" }, /baseBranch must be a non-empty string when given/],
    ]) {
      const res = await post(base, body);
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.match(res.body.error, field);
    }
    assert.equal(supervisor.calls.length, 1, "a refused body never reaches supervisor.start");
  } finally {
    await steward.close();
  }
});

test("#520 unwired inert keys are ignored with an explicit warning in the response body", async () => {
  const supervisor = recordingSupervisor();
  const steward = makeSteward(supervisor);
  try {
    const base = await listen(steward);
    const res = await post(base, { task: "t", autonomous: true, generateFollowups: false, todoId: "todo-9", reasoningEffort: "high" });
    assert.equal(res.status, 201);
    assert.deepEqual(res.body.warnings, [
      "autonomous is not wired in the Vito steward — the run started without it",
      "generateFollowups is not wired in the Vito steward — the run started without it",
      "reasoningEffort is not wired in the Vito steward — the run started without it",
      "todoId is not wired in the Vito steward — the run started without it",
    ]);
    assert.equal(supervisor.calls.length, 1);
    const quiet = await post(base, { task: "t", worktree: undefined });
    assert.equal(quiet.body.warnings, undefined, "no warning when nothing unwired was sent");
  } finally {
    await steward.close();
  }
});

test("#520 the live-run 409 and the preflight 503 surface as the contract's error shape", async () => {
  const busy = recordingSupervisor({ throwOnStart: new StewardHttpError(409, "a run is already live (run x) — cancel it or wait for it to finish before starting another") });
  const stewardBusy = makeSteward(busy);
  try {
    const base = await listen(stewardBusy);
    const res = await post(base, { task: "t" });
    assert.equal(res.status, 409);
    assert.deepEqual(res.body, { error: "a run is already live (run x) — cancel it or wait for it to finish before starting another" });
  } finally {
    await stewardBusy.close();
  }

  const unready = recordingSupervisor({ throwOnStart: new StewardHttpError(503, "ERROR: /repo/.sandcastle/models.json missing — run bin/init-repo.sh to provision (it copies your host provider config into the repo).") });
  const stewardUnready = makeSteward(unready);
  try {
    const base = await listen(stewardUnready);
    const res = await post(base, { task: "t" });
    assert.equal(res.status, 503);
    assert.match(res.body.error, /models\.json missing/);
  } finally {
    await stewardUnready.close();
  }
});

test("#520 variants 1 is the accepted single-run form and starts the run", async () => {
  const supervisor = recordingSupervisor();
  const steward = makeSteward(supervisor);
  try {
    const base = await listen(steward);
    const res = await post(base, { task: "t", variants: 1 });
    assert.equal(res.status, 201);
    assert.equal(supervisor.calls.length, 1, "variants 1 means one run, so the run is created");
  } finally {
    await steward.close();
  }
});
