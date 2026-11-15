import { test } from "node:test";
import assert from "node:assert/strict";
import { vitoDocker } from "../src/provider.mjs";
import { CREATE_OPTIONS, fakeRunDocker, flagValue, runArgsOf } from "./provider-fixture.mjs";

test("the creator owns container identity: deterministic name and vito.* labels", async () => {
  const log = [];
  const { provider, containerName, labels, stop, stopSync } = vitoDocker(
    { runId: "20261108-181530-ab12", task: "do a thing", createdAt: "2026-11-08T18:15:30.000Z" },
    { runDocker: fakeRunDocker(log) },
  );
  assert.equal(provider.tag, "bind-mount");
  assert.equal(provider.name, "vito-docker");
  assert.equal(containerName, "vito-20261108-181530-ab12");
  assert.deepEqual(labels, {
    "vito.run-id": "20261108-181530-ab12",
    "vito.task": "do a thing",
    "vito.created-at": "2026-11-08T18:15:30.000Z",
  });
  const handle = await provider.create(CREATE_OPTIONS);
  const args = runArgsOf(log);
  assert.ok(args, "docker run must be invoked");
  assert.equal(flagValue(args, "--name"), "vito-20261108-181530-ab12");
  assert.equal(flagValue(args, "--label"), "vito.run-id=20261108-181530-ab12");
  assert.equal(typeof stop, "function");
  assert.equal(typeof stopSync, "function");
  assert.equal(handle.worktreePath, "/home/agent/workspace");
});

test("vitoDocker refuses to build identity without a runId", () => {
  assert.throws(() => vitoDocker({}), /requires a runId/);
});
