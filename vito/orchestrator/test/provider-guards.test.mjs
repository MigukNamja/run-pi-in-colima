import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { checkImageUid, dockerExec } from "../src/provider-docker.mjs";
import { processFileMountParents } from "../src/provider-mounts.mjs";
import { vitoDocker } from "../src/provider.mjs";
import { CREATE_OPTIONS, fakeRunDocker, fakeSpawn } from "./provider-fixture.mjs";

function buildHandle({ responses = {}, spawnLog = [], dockerLog = [] } = {}) {
  const { provider } = vitoDocker(
    { runId: "guard1", task: "t", createdAt: "c", noSignalHandlers: true },
    { runDocker: fakeRunDocker(dockerLog, responses), spawnImpl: fakeSpawn(spawnLog) },
  );
  return provider.create(CREATE_OPTIONS);
}

test("dockerExec resolves with the docker CLI's stdout", async () => {
  const bin = mkdtempSync(join(tmpdir(), "docker-stub-"));
  const stub = join(bin, "docker");
  writeFileSync(stub, "#!/bin/sh\necho docker-stub-ok\n");
  chmodSync(stub, 0o755);
  const previousPath = process.env.PATH;
  process.env.PATH = `${bin}:${previousPath}`;
  try {
    assert.equal(await dockerExec(["info"]), "docker-stub-ok\n");
  } finally {
    process.env.PATH = previousPath;
  }
});

test("checkImageUid names the build command when the image is missing", async () => {
  await assert.rejects(
    checkImageUid(async () => {
      throw new Error("No such image");
    }, "vito-missing", 1000),
    /not found locally[\s\S]*build-image/,
  );
});

test("interactiveExec runs docker exec -i with the working directory and resolves the exit code", async () => {
  const spawnLog = [];
  const handle = await buildHandle({ spawnLog });
  const pending = handle.interactiveExec(["git", "status"], { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), cwd: "/tmp" });
  const call = spawnLog[0];
  assert.deepEqual(call.args.slice(0, 4), ["exec", "-i", "-w", "/tmp"]);
  assert.deepEqual(call.args.slice(-2), ["git", "status"]);
  call.proc.emit("close", 3);
  assert.deepEqual(await pending, { exitCode: 3 });
});

test("interactiveExec allocates a tty for a tty stdin and rejects on spawn errors", async () => {
  const spawnLog = [];
  const handle = await buildHandle({ spawnLog });
  const pending = handle.interactiveExec(["sh"], { stdin: { isTTY: true }, stdout: new PassThrough(), stderr: new PassThrough() });
  const call = spawnLog[0];
  assert.equal(call.args[1], "-it");
  call.proc.emit("error", new Error("cannot start service"));
  await assert.rejects(pending, /docker exec failed: cannot start service/);
});

test("copyFileIn and copyFileOut run docker cp in both directions", async () => {
  const dockerLog = [];
  const handle = await buildHandle({ dockerLog });
  assert.equal(await handle.copyFileIn("/repo/a.txt", "/home/agent/workspace/a.txt"), undefined);
  assert.equal(await handle.copyFileOut("/home/agent/workspace/a.txt", "/repo/b.txt"), undefined);
  const cps = dockerLog.filter((args) => args[0] === "cp");
  assert.equal(cps.length, 2);
  assert.match(cps[0][2], /workspace\/a\.txt$/);
  assert.match(cps[1][1], /workspace\/a\.txt$/);
});

test("copyFileIn and copyFileOut wrap docker cp failures with their direction", async () => {
  const handle = await buildHandle({ responses: { throwOn: "cp", throwMessage: "cp boom" } });
  await assert.rejects(handle.copyFileIn("/repo/a", "/home/agent/workspace/a"), /docker cp \(in\) failed: cp boom/);
  await assert.rejects(handle.copyFileOut("/home/agent/workspace/a", "/repo/b"), /docker cp \(out\) failed: cp boom/);
});

test("processFileMountParents skips mounts whose host path cannot be stat-ed", () => {
  const parents = processFileMountParents([{ hostPath: "/definitely/not/there/x.json", sandboxPath: "/home/agent/x.json" }]);
  assert.deepEqual(parents, []);
});
