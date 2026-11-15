import { test } from "node:test";
import assert from "node:assert/strict";
import { vitoDocker } from "../src/provider.mjs";
import { CREATE_OPTIONS, fakeRunDocker, runArgsOf } from "./provider-fixture.mjs";

test("all three labels ride the docker run argv", async () => {
  const log = [];
  const { provider } = vitoDocker(
    { runId: "r2", task: "t", createdAt: "c" },
    { runDocker: fakeRunDocker(log) },
  );
  await provider.create(CREATE_OPTIONS);
  const args = runArgsOf(log);
  const labelPairs = args.flatMap((a, i) => (a === "--label" ? [args[i + 1]] : []));
  assert.deepEqual(labelPairs.sort(), ["vito.created-at=c", "vito.run-id=r2", "vito.task=t"]);
});

test("a stale container with the deterministic name refuses instead of reusing", async () => {
  const log = [];
  const { provider } = vitoDocker(
    { runId: "stale", task: "t", createdAt: "c" },
    { runDocker: fakeRunDocker(log, { ps: "vito-stale\n" }) },
  );
  await assert.rejects(
    () => provider.create(CREATE_OPTIONS),
    /Container 'vito-stale' already exists/,
  );
  assert.equal(runArgsOf(log), undefined, "no docker run may follow the stale-name refusal");
});

test("image uid pre-flight fails loud on a mismatch", async () => {
  const log = [];
  const { provider } = vitoDocker(
    { runId: "uid", task: "t", createdAt: "c", imageName: "img" },
    { runDocker: fakeRunDocker(log, { image: "1234:1234\n" }) },
  );
  await assert.rejects(() => provider.create(CREATE_OPTIONS), /UID mismatch: image 'img' was built with UID 1234/);
  assert.equal(runArgsOf(log), undefined);
});
