import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createSteward } from "../src/server.mjs";
import { Supervisor } from "../src/supervisor.mjs";
import { createStepLauncher } from "../src/supervisor-step.mjs";
import { MANAGER_TOKEN_HEADER } from "../src/server-replies.mjs";
import { request, seedRecord, waitFor } from "./server-fixture.mjs";
import { sink } from "./supervisor-fixture.mjs";

function rig({ createClone, cloneArgs } = {}) {
  const runs = mkdtempSync(join(tmpdir(), "step-sup-"));
  const models = join(runs, "models.json");
  const calls = [];
  const sent = [];
  const children = [];
  const revoked = [];
  const spawnImpl = (cmd, args) => {
    const stdin = new PassThrough();
    stdin.on("data", (d) => sent.push(...d.toString().split("\n").filter(Boolean).map((l) => JSON.parse(l))));
    const child = Object.assign(new EventEmitter(), { cmd, args, stdin, stdout: new PassThrough(), stderr: new PassThrough() });
    children.push(child);
    return child;
  };
  const gateway = { port: 1, issue: (scope) => (calls.push(`issue ${scope.issue}`), "t".repeat(64)), revoke: (id) => revoked.push(id) };
  const launcher = createStepLauncher({
    repoRoot: runs, runsDir: runs, modelsJson: models, gateway, uid: 1, gid: 1, steerPollMs: 10,
    deps: {
      createClone: createClone ?? (async (a) => (cloneArgs?.push(a), mkdirSync(join(a.dest, ".git"), { recursive: true }))),
      fetchBranch: async () => calls.push("handback"),
      runDocker: (a) => calls.push(a.join(" ")),
      runner: { startProxy: async () => ({ network: "rpi-proxy-zz", teardown: async () => calls.push("proxy-teardown") }), spawnImpl, runDocker: (a) => calls.push(a.join(" ")) },
    },
  });
  const supervisor = new Supervisor({ runsDir: runs, repoRoot: runs, stepLauncher: launcher, preflight: () => {}, out: sink(), err: sink(), pumpMs: 20 });
  const steward = createSteward({ port: 0, runsDir: runs, repoRoot: runs, supervisor, fixturesDir: resolve(import.meta.dirname, "..", "..", "front-end", "server", "fixtures") });
  const read = (id) => JSON.parse(readFileSync(join(runs, id, "record.json"), "utf8"));
  return { runs, calls, sent, children, revoked, supervisor, steward, read };
}

function post(port, steward, action, body) {
  const headers = { "content-type": "application/json", [MANAGER_TOKEN_HEADER]: steward.managerToken };
  return request(port, "POST", `/api/vito/managers/m1/${action}`, { headers, body: JSON.stringify(body), token: false });
}

test("#1053 a run starts through the step runner and a task-message reaches the child as a steering prompt", async () => {
  const { runs, steward, supervisor, children, sent, calls, revoked, read } = rig();
  const { port } = await steward.listen();
  seedRecord(runs, "m1", "running");
  try {
    const id = supervisor.start("do it", { issue: 7 });
    await waitFor(() => read(id).status === "running", "running");
    assert.equal(read(id).branch, `vito/${id}`);
    assert.deepEqual(sent[0], { type: "prompt", message: "do it" });
    assert.equal((await post(port, steward, "task-message", { taskId: id, message: "go left" })).status, 202);
    await waitFor(() => sent.some((c) => c.message === "go left"), "steer");
    assert.equal(sent.at(-1).streamingBehavior, "steer");
    children[0].emit("exit", 0, null);
    await waitFor(() => read(id).status === "done", "done");
    assert.ok(calls.includes("issue 7"));
    assert.ok(calls.includes("handback"));
    assert.ok(calls.includes(`rm -f vito-step-${id}`));
    assert.deepEqual(revoked, [id]);
  } finally {
    await steward.close();
  }
});

test("#1055 the run clone is made on the run branch at the base and is kept after a cancel and still gets its handback fetch", async () => {
  const cloneArgs = [];
  const { runs, steward, supervisor, children, calls, read } = rig({ cloneArgs });
  try {
    const id = supervisor.start("do it");
    await waitFor(() => read(id).status === "running", "running");
    assert.equal(cloneArgs[0].branch, `vito/${id}`);
    assert.equal(cloneArgs[0].base, "HEAD");
    supervisor.cancel(id);
    children[0].emit("exit", 143, null);
    await waitFor(() => read(id).status === "cancelled", "cancelled");
    assert.ok(calls.includes("handback"));
    assert.ok(existsSync(join(runs, id, "clone", ".git")));
  } finally {
    await steward.close();
  }
});

test("#1053 cancel stops the container, the run ends cancelled and teardown still runs", async () => {
  const { steward, supervisor, children, calls, read } = rig();
  try {
    const id = supervisor.start("do it");
    await waitFor(() => read(id).status === "running", "running");
    supervisor.cancel(id);
    assert.ok(calls.includes(`stop vito-step-${id}`));
    children[0].emit("exit", 143, null);
    await waitFor(() => read(id).status === "cancelled", "cancelled");
    assert.ok(calls.includes("proxy-teardown"));
  } finally {
    await steward.close();
  }
});

test("#1053 a refused launch fails the run with the reason and leaves nothing running", async () => {
  const { steward, supervisor, read } = rig({ createClone: async () => { throw new Error("clone refused"); } });
  try {
    const id = supervisor.start("do it");
    await waitFor(() => read(id).status === "failed", "failed");
    assert.match(read(id).exitReason, /clone refused/);
    assert.match(supervisor.failureFor(id), /clone refused/);
    assert.equal(supervisor.activeRunId, null);
  } finally {
    await steward.close();
  }
});

test("#1053 a retried run resumes the failed run's session dir and sends no new task prompt", async () => {
  const { runs, steward, supervisor, children, sent, read } = rig();
  const { port } = await steward.listen();
  seedRecord(runs, "m1", "running");
  seedRecord(runs, "old1", "failed", { task: "redo me", request: { issue: 3 } });
  mkdirSync(join(runs, "old1", "clone", ".git"), { recursive: true });
  try {
    const retried = await post(port, steward, "task-retry", { taskId: "old1" });
    const id = JSON.parse(retried.text).id;
    await waitFor(() => children.length === 1, "child");
    const args = children[0].args;
    assert.ok(args.includes("--continue"));
    assert.ok(args.includes(`${join(runs, "old1", "session")}:/sess`));
    assert.equal(sent.length, 0);
    assert.ok(existsSync(join(runs, "old1", "session")));
    children[0].emit("exit", 0, null);
    await waitFor(() => read(id).status === "done", "done");
  } finally {
    await steward.close();
  }
});
