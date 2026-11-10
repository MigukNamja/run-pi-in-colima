import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { vitoDocker, buildDockerRunArgs, processFileMountParents, resolveUserMounts } from "../src/provider.mjs";

function mountFixturePath() {
  const dir = mkdtempSync(join(tmpdir(), "vito-mount-fixture-"));
  const hostFile = join(dir, "hostname");
  writeFileSync(hostFile, "fixture\n");
  return hostFile;
}

function fakeRunDocker(log, responses = {}) {
  return async (args) => {
    log.push(args);
    const key = args[0];
    if (key === "ps") return responses.ps ?? "";
    if (key === "image") return responses.image ?? "";
    if (key === "run") return responses.run ?? "abc123deadbeef";
    if (responses.throwOn === key) throw new Error(responses.throwMessage ?? `docker ${key} failed`);
    return "";
  };
}

function fakeSpawn(log) {
  return (file, args, opts) => {
    const proc = new EventEmitter();
    proc.stdout = new PassThrough();
    proc.stderr = new PassThrough();
    const stdinWrites = [];
    const call = { file, args, opts, proc, stdinWrites, stdinEnded: false };
    proc.stdin = {
      write: (chunk) => stdinWrites.push(chunk),
      end: () => {
        call.stdinEnded = true;
      },
    };
    log.push(call);
    return proc;
  };
}

function execFixture(runId, vitoOptions = {}) {
  const dockerLog = [];
  const spawnLog = [];
  const { provider } = vitoDocker(
    { runId, task: "t", createdAt: "c", noSignalHandlers: true, ...vitoOptions },
    { runDocker: fakeRunDocker(dockerLog), spawnImpl: fakeSpawn(spawnLog) },
  );
  return { provider, dockerLog, spawnLog };
}

const CREATE_OPTIONS = {
  worktreePath: "/repo/.sandcastle/worktrees/vito-run1",
  hostRepoPath: "/repo",
  mounts: [{ hostPath: "/repo/.sandcastle/worktrees/vito-run1", sandboxPath: "/home/agent/workspace" }],
  env: { PI_CODING_AGENT_SESSION_DIR: "/home/agent/workspace/.sandcastle/pi-sessions" },
};

function runArgsOf(log) {
  return log.find((args) => args[0] === "run");
}

function flagValue(args, flag) {
  const i = args.indexOf(flag);
  return i === -1 ? undefined : args[i + 1];
}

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

test("run argv carries env, workdir, user, image, and the identity mount last-image-first ordering", async () => {
  const log = [];
  const { provider } = vitoDocker(
    {
      runId: "r3",
      task: "t",
      createdAt: "c",
      imageName: "sandcastle:run-pi-in-colima-afk",
      env: { PI_CODING_AGENT_SESSION_DIR: "/home/agent/workspace/.sandcastle/pi-sessions" },
      network: "rpi-proxy-x",
      cpus: 2,
    },
    { runDocker: fakeRunDocker(log) },
  );
  await provider.create(CREATE_OPTIONS);
  const args = runArgsOf(log);
  assert.equal(flagValue(args, "-e"), "PI_CODING_AGENT_SESSION_DIR=/home/agent/workspace/.sandcastle/pi-sessions");
  assert.equal(flagValue(args, "-w"), "/home/agent/workspace");
  assert.equal(flagValue(args, "--user"), `${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}`);
  assert.equal(flagValue(args, "--network"), "rpi-proxy-x");
  assert.equal(flagValue(args, "--cpus"), "2");
  assert.equal(args.at(-1), "sandcastle:run-pi-in-colima-afk");
  const volume = flagValue(args, "-v");
  assert.match(volume, /^\/repo\/\.sandcastle\/worktrees\/vito-run1:\/home\/agent\/workspace:z$/);
  assert.ok(args.includes("HOME=/home/agent"), "HOME must be pinned for the agent user");
});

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

test("image uid pre-flight fails loud on a mismatch", async () => {
  const log = [];
  const { provider } = vitoDocker(
    { runId: "uid", task: "t", createdAt: "c", imageName: "img" },
    { runDocker: fakeRunDocker(log, { image: "1234:1234\n" }) },
  );
  await assert.rejects(() => provider.create(CREATE_OPTIONS), /UID mismatch: image 'img' was built with UID 1234/);
  assert.equal(runArgsOf(log), undefined);
});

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

test("buildDockerRunArgs places labels before env and the image last", () => {
  const args = buildDockerRunArgs({
    containerName: "vito-x",
    labels: { "vito.run-id": "x" },
    env: { A: "1" },
    volumeMounts: [{ hostPath: "/h", sandboxPath: "/s", readonly: true }],
    workdir: "/s",
    user: "1:1",
    network: ["n1", "n2"],
    groups: ["docker", 999],
    devices: ["/dev/kvm"],
    cpus: 1.5,
    selinuxLabel: "z",
    imageName: "img:1",
  });
  assert.deepEqual(args, [
    "run",
    "-d",
    "--name",
    "vito-x",
    "--label",
    "vito.run-id=x",
    "-e",
    "A=1",
    "-v",
    "/h:/s:ro,z",
    "-w",
    "/s",
    "--user",
    "1:1",
    "--network",
    "n1",
    "--network",
    "n2",
    "--group-add",
    "docker",
    "--group-add",
    "999",
    "--device",
    "/dev/kvm",
    "--cpus",
    "1.5",
    "img:1",
  ]);
});

test("vitoDocker refuses to build identity without a runId", () => {
  assert.throws(() => vitoDocker({}), /requires a runId/);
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
