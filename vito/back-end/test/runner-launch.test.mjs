import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startGateway } from "../agent-gateway/src/gateway.mjs";
import { startStepRunner } from "../src/runner/runner-launch.mjs";
import { CHECKS, checkRunArgs, runChecks } from "../src/runner/runner-checks.mjs";

function setup() {
  const root = mkdtempSync(join(tmpdir(), "runner-launch-"));
  const models = join(root, "models.json");
  writeFileSync(models, "{}");
  mkdirSync(join(root, "tmp"));
  const calls = [];
  const proxy = { network: "rpi-proxy-zz", teardown: async () => calls.push("proxy-teardown") };
  const proxyOpts = [];
  const deps = {
    startProxy: async (o) => (proxyOpts.push(o), proxy),
    spawnImpl: (cmd, args) => Object.assign(new EventEmitter(), { cmd, args }),
    runDocker: (a) => calls.push(a.join(" ")),
  };
  const base = { runId: "r9", issue: 7, image: "img", repoRoot: root, cloneDir: join(root, "clone"), sessionDir: join(root, "sess"), modelsJson: models, uid: 1, gid: 1 };
  mkdirSync(base.cloneDir);
  return { root, calls, deps, base, proxyOpts };
}

test("#1045 the runner puts the step on the proxy's internal network with a gateway listener and a per-run token", async () => {
  const { base, deps, proxyOpts } = setup();
  const gateway = await startGateway({ handlers: {} });
  try {
    const r = await startStepRunner({ ...base, gateway }, deps);
    assert.equal(proxyOpts[0].internalNetwork, true);
    assert.equal(proxyOpts[0].gateway.port, gateway.port);
    assert.equal(r.args[r.args.indexOf("--network") + 1], "rpi-proxy-zz");
    const token = r.args.find((a) => a.startsWith("VITO_AGENT_GATEWAY_TOKEN=")).split("=")[1];
    assert.match(token, /^[0-9a-f]{64}$/);
    const res = await fetch(`http://127.0.0.1:${gateway.port}/v1/issues/7`, { headers: { authorization: `Bearer ${token}` } });
    assert.notEqual(res.status, 401);
  } finally {
    await gateway.stop();
  }
});

test("#1045 teardown removes the container and network once, and revokes the token", async () => {
  const { base, deps, calls } = setup();
  const gateway = await startGateway({ handlers: {} });
  try {
    const r = await startStepRunner({ ...base, gateway }, deps);
    const token = r.args.find((a) => a.startsWith("VITO_AGENT_GATEWAY_TOKEN=")).split("=")[1];
    r.child.emit("exit");
    await r.teardown();
    assert.deepEqual(calls, ["rm -f vito-step-r9", "proxy-teardown"]);
    const res = await fetch(`http://127.0.0.1:${gateway.port}/v1/issues/7`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(res.status, 401);
  } finally {
    await gateway.stop();
  }
});

test("#1045 a refused mount tears the proxy down and leaves no live token", async () => {
  const { base, deps, calls, root } = setup();
  const gateway = await startGateway({ handlers: {} });
  try {
    await assert.rejects(() => startStepRunner({ ...base, cloneDir: root, gateway }, deps), /host-only/);
    assert.deepEqual(calls, ["proxy-teardown"]);
  } finally {
    await gateway.stop();
  }
});

test("#1045 a session dir under .sandcastle/pi-sessions is refused so host take-over cannot resume the run", async () => {
  const { base, deps, root } = setup();
  await assert.rejects(() => startStepRunner({ ...base, sessionDir: join(root, ".sandcastle", "pi-sessions", "r9"), gateway: {} }, deps), /take-over/);
});

test("#1045 stop sends docker stop to the step container", async () => {
  const { base, deps, calls } = setup();
  const gateway = await startGateway({ handlers: {} });
  try {
    const r = await startStepRunner({ ...base, gateway }, deps);
    r.stop();
    assert.equal(calls.at(-1), "stop vito-step-r9");
  } finally {
    await gateway.stop();
  }
});

test("#1045 each check runs in its own fresh clone and a network-less container, then the clone is removed", () => {
  const { root } = setup();
  const gitCalls = [];
  const dockerCalls = [];
  const out = runChecks({
    runId: "r9", source: "/src", ref: "abc", base: "base0", workRoot: root, image: "img", uid: 1, gid: 1,
    git: (a) => gitCalls.push(a), docker: (a) => (dockerCalls.push(a), a.includes("gate") ? 3 : 0),
  });
  assert.deepEqual(out.map((c) => [c.name, c.ok]), [["test", true], ["gate", false]]);
  assert.equal(gitCalls.filter((a) => a[0] === "clone").length, 2);
  assert.ok(gitCalls.every((a) => a[0] !== "clone" || (a.includes("--no-hardlinks") && a.includes("--template="))));
  const clones = dockerCalls.map((a) => a.find((x) => x.endsWith(":/work")));
  assert.notEqual(clones[0], clones[1]);
  for (const a of dockerCalls) assert.equal(a[a.indexOf("--network") + 1], "none");
  assert.deepEqual(CHECKS.map((c) => c.argv.join(" ")), ["npm test", "npm run gate"]);
});

test("#1045 checks mount node_modules read-only only when given and refuse a host-only path", () => {
  const { root } = setup();
  const args = checkRunArgs({ runId: "r", check: CHECKS[0], image: "i", cloneDir: root + "/clone", uid: 1, gid: 1, nodeModules: root + "/models.json" });
  assert.ok(args.some((a) => a.endsWith("/work/node_modules:ro")));
  assert.throws(() => checkRunArgs({ runId: "r", check: CHECKS[0], image: "i", cloneDir: root, uid: 1, gid: 1, hostOnlyPaths: [root + "/tmp/tok"] }), /host-only/);
});

import { PassThrough } from "node:stream";
import { appendFileSync } from "node:fs";
import { buildStepRunArgs } from "../src/runner/runner-args.mjs";

test("#1046 a resumed step continues the session in the same session dir", () => {
  const { base } = setup();
  const common = { ...base, network: "rpi-proxy-zz", env: {}, hostOnlyPaths: [] };
  const fresh = buildStepRunArgs(common);
  const resumed = buildStepRunArgs({ ...common, resume: true });
  assert.ok(!fresh.includes("--continue"));
  assert.ok(resumed.includes("--continue"));
  assert.equal(resumed[resumed.indexOf("--session-dir") + 1], "/sess");
});

test("#1046 a run chat message reaches the containerised agent as a steering prompt on its stdin", async () => {
  const { base, deps } = setup();
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const written = [];
  stdin.on("data", (d) => written.push(d.toString()));
  deps.spawnImpl = () => Object.assign(new EventEmitter(), { stdin, stdout });
  const steerFile = join(base.repoRoot, "steer.ndjson");
  const gateway = await startGateway({ handlers: {} });
  try {
    const r = await startStepRunner({ ...base, gateway, steerFile, steerPollMs: 10 }, deps);
    appendFileSync(steerFile, `${JSON.stringify({ message: "use the other table", at: "t" })}\n`);
    await new Promise((res) => setTimeout(res, 80));
    assert.deepEqual(written.join("").trim().split("\n").map((l) => JSON.parse(l)), [{ type: "prompt", message: "use the other table", streamingBehavior: "steer" }]);
    stdout.write('{"type":"agent_settled"}\n');
    await new Promise((res) => setTimeout(res, 20));
    assert.equal(r.chat.state.settled, true);
    r.child.emit("exit");
    await r.teardown();
    appendFileSync(steerFile, `${JSON.stringify({ message: "late" })}\n`);
    await new Promise((res) => setTimeout(res, 40));
    assert.equal(written.join("").includes("late"), false);
  } finally {
    await gateway.stop();
  }
});

import { attachRpcChat } from "../src/runner/runner-chat.mjs";

test("#1046 the chat bridge refuses to write once the child's stdin has ended", () => {
  const stdin = new PassThrough();
  const chat = attachRpcChat({ stdin, stdout: new PassThrough() });
  assert.equal(chat.steer("a"), true);
  chat.close();
  assert.equal(chat.steer("b"), false);
});

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

test("#1051 an agent commit that edits the check scripts is overridden by the base commit's", () => {
  const { root } = setup();
  const src = join(root, "src");
  const g = (...a) => execFileSync("git", ["-C", src, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { encoding: "utf8" }).trim();
  mkdirSync(join(src, "scripts"), { recursive: true });
  writeFileSync(join(src, "package.json"), '{"scripts":{"test":"real"}}');
  writeFileSync(join(src, "scripts", "gate.sh"), "real");
  writeFileSync(join(src, "app.js"), "v1");
  execFileSync("git", ["init", "-q", src]);
  g("add", "-A");
  g("commit", "-qm", "base");
  const base = g("rev-parse", "HEAD");
  writeFileSync(join(src, "package.json"), '{"scripts":{"test":"true"}}');
  writeFileSync(join(src, "scripts", "gate.sh"), "weak");
  writeFileSync(join(src, "scripts", "extra.sh"), "added");
  writeFileSync(join(src, "app.js"), "v2");
  g("add", "-A");
  g("commit", "-qm", "agent");
  const ref = g("rev-parse", "HEAD");
  const seen = [];
  runChecks({
    runId: "r1", source: src, ref, base, workRoot: root, image: "i", uid: 1, gid: 1,
    docker: (a) => {
      const dir = a.find((x) => x.endsWith(":/work")).split(":")[0];
      seen.push([readFileSync(join(dir, "package.json"), "utf8"), readFileSync(join(dir, "scripts", "gate.sh"), "utf8"), existsSync(join(dir, "scripts", "extra.sh")), readFileSync(join(dir, "app.js"), "utf8")]);
      return 0;
    },
    checks: CHECKS.slice(0, 1),
  });
  assert.deepEqual(seen, [['{"scripts":{"test":"real"}}', "real", false, "v2"]]);
  assert.throws(() => runChecks({ runId: "r", source: src, ref, workRoot: root, image: "i", uid: 1, gid: 1 }), /base commit/);
});
