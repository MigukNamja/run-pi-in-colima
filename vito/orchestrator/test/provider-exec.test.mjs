import { test } from "node:test";
import assert from "node:assert/strict";
import { vitoDocker } from "../src/provider.mjs";
import { CREATE_OPTIONS, execFixture, fakeRunDocker } from "./provider-fixture.mjs";

test("handle.close stops and removes the container", async () => {
  const log = [];
  const { provider } = vitoDocker(
    { runId: "closer", task: "t", createdAt: "c" },
    { runDocker: fakeRunDocker(log) },
  );
  const handle = await provider.create(CREATE_OPTIONS);
  await handle.close();
  const after = log.slice(log.findIndex((a) => a[0] === "run") + 1);
  assert.deepEqual(
    after.filter((a) => a[0] === "stop" || a[0] === "rm").map((a) => [a[0], a[1]]),
    [
      ["stop", "vito-closer"],
      ["rm", "vito-closer"],
    ],
  );
});

test("handle.exec without stdin spawns docker exec with ignore stdio and resolves chunked output", async () => {
  const { provider, spawnLog } = execFixture("execx");
  const handle = await provider.create(CREATE_OPTIONS);
  const pending = handle.exec("uname -a");
  const call = spawnLog.at(-1);
  assert.equal(call.file, "docker");
  assert.deepEqual(call.args, ["exec", "vito-execx", "sh", "-c", "uname -a"]);
  assert.deepEqual(call.opts.stdio, ["ignore", "pipe", "pipe"]);
  call.proc.stdout.end("linux\n");
  call.proc.stderr.end("warn\n");
  call.proc.emit("close", 7);
  assert.deepEqual(await pending, { stdout: "linux\n", stderr: "warn\n", exitCode: 7 });
  await handle.close();
});

test("handle.exec with stdin pipes the payload through and takes the sudo and cwd shaping", async () => {
  const { provider, spawnLog } = execFixture("execin");
  const handle = await provider.create(CREATE_OPTIONS);
  const pending = handle.exec("tee /tmp/echo", { stdin: "payload\n", sudo: true, cwd: "/tmp" });
  const call = spawnLog.at(-1);
  assert.deepEqual(call.args, ["exec", "-i", "-w", "/tmp", "vito-execin", "sh", "-c", "sudo tee /tmp/echo"]);
  assert.deepEqual(call.opts.stdio, ["pipe", "pipe", "pipe"]);
  assert.deepEqual(call.stdinWrites, ["payload\n"]);
  assert.equal(call.stdinEnded, true);
  call.proc.stdout.end("payload\n");
  call.proc.emit("close", null);
  assert.deepEqual(await pending, { stdout: "payload\n", stderr: "", exitCode: 0 });
  await handle.close();
});

test("handle.exec onLine streams every line and resolves with only the tail within maxOutputTailChars", async () => {
  const { provider, spawnLog } = execFixture("execlines", { maxOutputTailChars: 10 });
  const handle = await provider.create(CREATE_OPTIONS);
  const lines = [];
  const pending = handle.exec("seq 1 3", { onLine: (line) => lines.push(line) });
  const call = spawnLog.at(-1);
  assert.deepEqual(call.args, ["exec", "vito-execlines", "sh", "-c", "seq 1 3"]);
  call.proc.stdout.end("aaaaaaaaaa\nbbbbbbbbbb\ncccccccccc\n");
  call.proc.stderr.end("warn\n");
  await new Promise((resolve) => setImmediate(resolve));
  call.proc.emit("close", null);
  const result = await pending;
  assert.deepEqual(lines, ["aaaaaaaaaa", "bbbbbbbbbb", "cccccccccc"]);
  assert.equal(result.stdout, "cccccccccc");
  assert.equal(result.stderr, "warn\n");
  assert.equal(result.exitCode, 0);
  await handle.close();
});

test("handle.exec rejects with the docker exec failure when the spawned process errors", async () => {
  const { provider, spawnLog } = execFixture("execerr");
  const handle = await provider.create(CREATE_OPTIONS);
  const pending = handle.exec("docker inspect self");
  const call = spawnLog.at(-1);
  call.proc.emit("error", new Error("spawn docker ENOENT"));
  await assert.rejects(pending, /docker exec failed: spawn docker ENOENT/);
  await handle.close();
});
