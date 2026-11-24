import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/runner/run-one.mjs";
import { stewardConfig } from "../src/server-config.mjs";
import { readEvents } from "../../orchestrator/src/events.mjs";

function repo() {
  const root = mkdtempSync(join(tmpdir(), "run-one-"));
  const git = (...a) => execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { encoding: "utf8" });
  execFileSync("git", ["init", "-q", "-b", "main", root]);
  mkdirSync(join(root, ".sandcastle"));
  writeFileSync(join(root, ".sandcastle", "models.json"), "{}");
  writeFileSync(join(root, "a.txt"), "a");
  git("add", "-A");
  git("commit", "-qm", "base");
  return { root, runsDir: join(root, "runs"), base: git("rev-parse", "HEAD").trim() };
}

function fakeDocker({ settle = true } = {}) {
  const calls = [];
  const spawned = [];
  const proxy = { network: "rpi-proxy-zz", teardown: async () => calls.push("proxy-teardown") };
  const sink = { write() {} };
  const checkCalls = [];
  const deps = {
    runChecks: (o) => (checkCalls.push(o), [{ name: "test", code: 0, ok: true }]),
    err: sink,
    signals: new EventEmitter(),
    steerPollMs: 10,
    startProxy: async () => proxy,
    spawnImpl: (cmd, args) => {
      const stdin = new PassThrough();
      const stdout = new PassThrough();
      const child = Object.assign(new EventEmitter(), { cmd, args, stdin, stdout });
      spawned.push(child);
      stdin.on("data", () => {
        stdout.write('{"type":"session","id":"sess-1"}\n{"type":"agent_start"}\n');
        if (settle) stdout.write('{"type":"agent_settled"}\n');
      });
      stdin.on("finish", () => setTimeout(() => child.emit("exit", 0), 5));
      return child;
    },
    runDocker: (a) => {
      calls.push(a.join(" "));
      if (a[0] === "stop") setTimeout(() => spawned[0].emit("exit", 143), 5);
    },
  };
  return { deps, calls, spawned, checkCalls };
}

const run = (r, d, extra = []) => main(["write the thing", "--run-id", "r1", ...extra], { ...d.deps, env: { VITO_REPO_ROOT: r.root, VITO_RUNS_DIR: r.runsDir } });
const record = (r) => JSON.parse(readFileSync(join(r.runsDir, "r1", "record.json"), "utf8"));

test("#1052 a started run executes pi rpc in the locked-down container and its events land in the run's event log", async () => {
  const r = repo();
  const d = fakeDocker();
  assert.equal(await run(r, d), 0);
  const args = d.spawned[0].args;
  assert.deepEqual(args.slice(args.indexOf("--mode"), args.indexOf("--mode") + 2), ["--mode", "rpc"]);
  assert.ok(args.includes("--cap-drop") && args.includes("--read-only"));
  assert.equal(args[args.indexOf("--network") + 1], "rpi-proxy-zz");
  const lines = readEvents(join(r.runsDir, "r1", "events.ndjson")).map((e) => JSON.parse(e.line).type);
  assert.deepEqual(lines, ["session", "agent_start", "agent_settled"]);
  assert.equal(record(r).status, "done");
  assert.equal(record(r).sessionId, "sess-1");
  assert.deepEqual(d.calls, ["rm -f vito-step-r1", "proxy-teardown"]);
});

test("#1052 the run works in its own clone on the run branch, cut from the base commit", async () => {
  const r = repo();
  const d = fakeDocker();
  await run(r, d);
  const clone = join(r.runsDir, "r1", "clone");
  assert.equal(execFileSync("git", ["-C", clone, "rev-parse", "--abbrev-ref", "HEAD"], { encoding: "utf8" }).trim(), "vito/r1");
  assert.equal(record(r).baseCommit, r.base);
  assert.ok(d.spawned[0].args.includes(`${clone}:/work`));
});

test("#1052 cancel stops the container and tears down network and token, closing the run cancelled", async () => {
  const r = repo();
  const d = fakeDocker({ settle: false });
  const done = run(r, d);
  await new Promise((res) => setTimeout(res, 300));
  d.deps.signals.emit("SIGTERM");
  assert.equal(await done, 0);
  assert.equal(record(r).status, "cancelled");
  assert.deepEqual(d.calls, ["stop vito-step-r1", "rm -f vito-step-r1", "proxy-teardown"]);
});

test("#1052 a failed container exit fails the run and still tears down", async () => {
  const r = repo();
  const d = fakeDocker();
  const spawn = d.deps.spawnImpl;
  d.deps.spawnImpl = (...a) => {
    const child = spawn(...a);
    child.stdin.removeAllListeners("finish");
    child.stdin.on("finish", () => setTimeout(() => child.emit("exit", 3), 5));
    return child;
  };
  await run(r, d);
  assert.equal(record(r).status, "failed");
  assert.match(record(r).exitReason, /exited 3/);
  assert.deepEqual(d.calls, ["rm -f vito-step-r1", "proxy-teardown"]);
});

test("#1052 the steward host-token file inside the run's clone refuses the launch and leaves nothing running", async () => {
  const r = repo();
  const d = fakeDocker();
  const token = join(r.runsDir, "r1", "clone", "tok");
  const prior = process.env.VITO_STEWARD_HOST_TOKEN_FILE;
  process.env.VITO_STEWARD_HOST_TOKEN_FILE = token;
  try {
    await run(r, d);
  } finally {
    if (prior === undefined) delete process.env.VITO_STEWARD_HOST_TOKEN_FILE;
    else process.env.VITO_STEWARD_HOST_TOKEN_FILE = prior;
  }
  assert.equal(d.spawned.length, 0);
  assert.equal(record(r).status, "failed");
  assert.match(record(r).exitReason, /host-only/);
  assert.deepEqual(d.calls, ["proxy-teardown"]);
});

test("#1052 the steward's default run command is the sandboxed runner", () => {
  const config = stewardConfig({ repoRoot: "/r" });
  assert.equal(config.spawnOnePath, "/r/vito/back-end/src/runner/run-one.mjs");
  assert.ok(existsSync(config.spawnOnePath.replace("/r", join(import.meta.dirname, "..", "..", ".."))));
});

test("#1056 a run that exits 0 runs the checks on its clone, pinned to the base commit recorded before the agent started", async () => {
  const r = repo();
  const d = fakeDocker();
  await run(r, d);
  assert.equal(d.checkCalls.length, 1);
  assert.equal(d.checkCalls[0].base, r.base);
  assert.equal(d.checkCalls[0].source, join(r.runsDir, "r1", "clone"));
  assert.equal(d.checkCalls[0].ref, "vito/r1");
  assert.deepEqual(record(r).checks, [{ name: "test", code: 0, ok: true }]);
});

test("#1056 a cancelled or failed run does not run the checks", async () => {
  const r = repo();
  const d = fakeDocker({ settle: false });
  const done = run(r, d);
  await new Promise((res) => setTimeout(res, 300));
  d.deps.signals.emit("SIGTERM");
  await done;
  assert.equal(d.checkCalls.length, 0);
});

test("#1057 attachments are staged, mounted read-only through the guard, and named in the prompt", async () => {
  const r = repo();
  const d = fakeDocker();
  const src = join(r.root, "note.txt");
  writeFileSync(src, "hello");
  const prompts = [];
  const spawn = d.deps.spawnImpl;
  d.deps.spawnImpl = (...a) => {
    const child = spawn(...a);
    child.stdin.on("data", (b) => prompts.push(String(b)));
    return child;
  };
  assert.equal(await run(r, d, ["--attachment", src]), 0);
  const staged = join(r.runsDir, "r1", "attachments");
  assert.ok(d.spawned[0].args.includes(`${staged}:/home/agent/attachments:ro`));
  assert.equal(readFileSync(join(staged, "note.txt"), "utf8"), "hello");
  assert.match(prompts.join(""), /mounted read-only at \/home\/agent\/attachments:\\n- \/home\/agent\/attachments\/note\.txt/);
  assert.match(prompts.join(""), /write the thing/);
  assert.deepEqual(record(r).attachments.map((a) => a.name), ["note.txt"]);
});

test("#1057 a run without attachments mounts nothing extra and sends the bare task", async () => {
  const r = repo();
  const d = fakeDocker();
  await run(r, d);
  assert.ok(!d.spawned[0].args.some((a) => a.includes("/home/agent/attachments")));
});
