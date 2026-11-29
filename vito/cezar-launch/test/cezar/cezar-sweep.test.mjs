import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixture } from "./cezar-fixture.mjs";

const plant = (f, { containers = "", networks = "" } = {}) => {
  writeFileSync(join(f.dir, "preexisting"), containers);
  writeFileSync(join(f.dir, "networks"), networks);
};
const log = (f) => readFileSync(join(f.dir, "docker.log"), "utf8").trim().split("\n");
const read = (f, name) => readFileSync(join(f.dir, name), "utf8");
const MUTATING = /^(rm|network (rm|disconnect|create)|stop|kill)\b/;

test("stop and restart remove leftover containers and networks with no launcher", () => {
  for (const cmd of ["stop", "restart"]) {
    const f = fixture();
    plant(f, { containers: "vito-cezar-r1\nvito-cezar-pub-r1\nvito-proxy-r1\n", networks: "vito-net-r1\nvito-net-r2\n" });
    const r = f.run(cmd);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(read(f, "preexisting").trim().replace(/vito-cezar-r7/, ""), "");
    assert.equal(read(f, "networks").trim(), "");
    assert.match(r.stdout, /removed network vito-net-r2/);
    f.cleanup();
  }
});

test("start removes leftovers first, one line each, then launches", () => {
  const f = fixture();
  plant(f, { containers: "vito-cezar-r1\nvito-proxy-r1\n", networks: "vito-net-r1\n" });
  const r = f.run("start");
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.split("\n").filter((l) => l.startsWith("removed "));
  assert.deepEqual(lines, ["removed container vito-cezar-r1", "removed container vito-proxy-r1", "removed network vito-net-r1"]);
  assert.equal(read(f, "networks").trim(), "");
  assert.ok(existsSync(join(f.dir, "launch.args")));
  f.cleanup();
});

test("start with a running launcher removes nothing and says so", () => {
  const f = fixture();
  assert.equal(f.run("start").status, 0);
  plant(f, { containers: "vito-proxy-r9\n", networks: "vito-net-r9\n" });
  const before = log(f).length;
  const r = f.run("start");
  assert.equal(r.status, 0);
  assert.match(r.stdout, /already running/);
  assert.equal(log(f).slice(before).filter((l) => MUTATING.test(l)).length, 0);
  assert.equal(read(f, "networks").trim(), "vito-net-r9");
  f.cleanup();
});

test("start with a running matching container and no launcher removes nothing", () => {
  const f = fixture();
  writeFileSync(join(f.dir, "running"), "vito-cezar-r5\n");
  plant(f, { containers: "vito-proxy-r5\n", networks: "vito-net-r5\n" });
  const r = f.run("start");
  assert.equal(r.status, 0);
  assert.match(r.stdout, /already running \(container vito-cezar-r5\); nothing removed/);
  assert.ok(!log(f).some((l) => MUTATING.test(l)));
  assert.ok(!existsSync(join(f.dir, "launch.args")));
  f.cleanup();
});

test("a vito resource outside the launcher's shapes is never removed", () => {
  const f = fixture();
  plant(f, { containers: "vito-other\nvito-cezar-rX\nvito-cezar-r1\nxvito-cezar-r1\n", networks: "vito-net-other\nvito-net-r1\n" });
  const r = f.run("stop");
  assert.equal(r.status, 0, r.stderr);
  const removed = log(f).filter((l) => /^rm /.test(l)).map((l) => l.split(" ").at(-1));
  assert.deepEqual(removed, ["vito-cezar-r1"]);
  assert.equal(read(f, "networks").trim(), "vito-net-other");
  f.cleanup();
});

test("containers are removed before any network", () => {
  const f = fixture();
  plant(f, { containers: "vito-cezar-r1\nvito-proxy-r1\n", networks: "vito-net-r1\n" });
  f.run("stop");
  const calls = log(f);
  const lastRm = calls.map((l, i) => (/^rm /.test(l) ? i : -1)).reduce((a, b) => Math.max(a, b));
  const firstNet = calls.findIndex((l) => /^network rm /.test(l));
  assert.ok(lastRm < firstNet);
  f.cleanup();
});

test("a network that refuses removal is retried, then disconnected with -f", () => {
  const f = fixture();
  plant(f, { networks: "vito-net-r1\nvito-net-r2\n" });
  writeFileSync(join(f.dir, "stuck", "vito-net-r1"), "1");
  writeFileSync(join(f.dir, "needs-disconnect", "vito-net-r2"), "");
  const r = f.run("stop");
  assert.equal(r.status, 0, r.stderr);
  const calls = log(f);
  assert.equal(calls.filter((l) => l === "network rm vito-net-r1").length, 2);
  assert.ok(calls.some((l) => l === "network disconnect -f vito-net-r2 vito-cezar-r1"));
  assert.ok(!calls.some((l) => l.startsWith("network disconnect -f vito-net-r1")));
  assert.equal(read(f, "networks").trim(), "");
  f.cleanup();
});

test("a surviving network is named and fails stop, restart and start", () => {
  for (const cmd of ["stop", "restart", "start"]) {
    const f = fixture();
    plant(f, { networks: "vito-net-r3\n" });
    writeFileSync(join(f.dir, "unremovable", "vito-net-r3"), "");
    const r = f.run(cmd);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /could not remove network vito-net-r3/);
    assert.ok(!existsSync(join(f.dir, "launch.args")));
    f.cleanup();
  }
});

test("the sweep separates what it repaired from what it could not", () => {
  const f = fixture();
  plant(f, { containers: "vito-cezar-r1\n", networks: "vito-net-r1\nvito-net-r3\n" });
  writeFileSync(join(f.dir, "unremovable", "vito-net-r3"), "");
  const r = f.run("stop");
  assert.equal(r.status, 1);
  assert.match(r.stdout, /repaired 2 leftover\(s\)/);
  assert.match(r.stderr, /could not repair; see the lines above/);
  f.cleanup();
});

test("restart twice in a row on a dirty state ends running both times", () => {
  const f = fixture();
  plant(f, { containers: "vito-cezar-pub-r1\nvito-proxy-r1\n", networks: "vito-net-r1\n" });
  writeFileSync(join(f.dir, "needs-disconnect", "vito-net-r1"), "");
  for (let i = 0; i < 2; i++) {
    const r = f.run("restart");
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /cezar started/);
    assert.equal(f.run("status").status, 0);
    plant(f, { containers: "vito-proxy-r2\n", networks: "vito-net-r2\n" });
  }
  f.cleanup();
});

test("status and --dry-run make no mutating docker call and still name strays", () => {
  const f = fixture();
  plant(f, { containers: "vito-cezar-r1\n", networks: "vito-net-r1\n" });
  const status = f.run("status");
  assert.equal(status.status, 1);
  assert.match(status.stdout, /stray container vito-cezar-r1 network vito-net-r1/);
  for (const cmd of ["start", "stop", "restart"]) {
    const r = f.run(`${cmd} --dry-run`);
    assert.match(r.stdout, /would remove container vito-cezar-r1/);
    assert.match(r.stdout, /would remove network vito-net-r1/);
  }
  assert.ok(!log(f).some((l) => MUTATING.test(l)));
  assert.equal(read(f, "networks").trim(), "vito-net-r1");
  f.cleanup();
});
