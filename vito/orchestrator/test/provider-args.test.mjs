import { test } from "node:test";
import assert from "node:assert/strict";
import { buildDockerRunArgs, vitoDocker } from "../src/provider.mjs";
import { CREATE_OPTIONS, fakeRunDocker, flagValue, runArgsOf } from "./provider-fixture.mjs";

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
