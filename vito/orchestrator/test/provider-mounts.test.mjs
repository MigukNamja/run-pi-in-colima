import { test } from "node:test";
import assert from "node:assert/strict";
import { processFileMountParents, resolveUserMounts, vitoDocker } from "../src/provider.mjs";
import { CREATE_OPTIONS, fakeRunDocker, mountFixturePath, runArgsOf } from "./provider-fixture.mjs";

test("file mounts get their parent dirs created in-container", async () => {
  const log = [];
  const { provider } = vitoDocker(
    {
      runId: "mounts",
      task: "t",
      createdAt: "c",
      mounts: [{ hostPath: mountFixturePath(), sandboxPath: "/home/agent/.sandcastle-config/models.json", readonly: true }],
    },
    { runDocker: fakeRunDocker(log) },
  );
  await provider.create(CREATE_OPTIONS);
  const exec = log.find((a) => a[0] === "exec");
  assert.ok(exec, "docker exec must create file-mount parents");
  assert.equal(exec[2], "0:0");
  assert.match(exec.at(-2), /^\/home\/agent\/\.sandcastle-config$/);
});

test("processFileMountParents and resolveUserMounts inherit the upstream mount semantics", () => {
  const hostFile = mountFixturePath();
  const mounts = resolveUserMounts([
    { hostPath: hostFile, sandboxPath: "~/.sandcastle-config/models.json", readonly: true },
  ]);
  assert.equal(mounts[0].sandboxPath, "/home/agent/.sandcastle-config/models.json");
  assert.equal(mounts[0].readonly, true);
  assert.throws(
    () => resolveUserMounts([{ hostPath: "relative-missing", sandboxPath: "/x" }]),
    /Mount hostPath does not exist: relative-missing/,
  );
  const parents = processFileMountParents(
    [{ hostPath: hostFile, sandboxPath: "/home/agent/.sandcastle-config/models.json" }],
    "/home/agent",
  );
  assert.deepEqual(parents, ["/home/agent/.sandcastle-config"]);
  assert.throws(
    () =>
      processFileMountParents([{ hostPath: hostFile, sandboxPath: "/opt/outside/file.json" }], "/home/agent"),
    /outside the sandbox home directory/,
  );
});
