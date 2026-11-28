import { test } from "node:test";
import { spawn, spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixture } from "./cezar-fixture.mjs";

test("start twice launches one instance", () => {
  const f = fixture();
  assert.equal(f.run("start").status, 0);
  const second = f.run("start");
  assert.equal(second.status, 0);
  assert.match(second.stdout, /already running/);
  const launches = readFileSync(join(f.dir, "launch.args"), "utf8").trim().split("\n");
  assert.equal(launches.length, 1);
  assert.match(launches[0], /^start \. --grant GH_GIT_COLIMA /);
  f.cleanup();
});

test("status is 0 while running, 3 after stop", () => {
  const f = fixture();
  f.run("start");
  const up = f.run("status");
  assert.equal(up.status, 0);
  assert.match(up.stdout, /launcher running pid \d+/);
  assert.match(up.stdout, /port 127\.0\.0\.1:\d+ answering/);
  assert.equal(f.run("stop").status, 0);
  assert.equal(f.run("status").status, 3);
  f.cleanup();
});

test("status after a crash reports a stale pidfile with exit 3", () => {
  const f = fixture();
  mkdirSync(join(f.dir, "state"));
  writeFileSync(join(f.dir, "state", "cezar.pid"), "999999\n");
  const r = f.run("status");
  assert.equal(r.status, 3);
  assert.match(r.stdout, /stale pidfile/);
  assert.equal(f.run("start").status, 0);
  f.cleanup();
});

test("stop with a recycled pid does not signal an unrelated process", () => {
  const f = fixture();
  mkdirSync(join(f.dir, "state"));
  writeFileSync(join(f.dir, "state", "cezar.pid"), `${process.pid}\n`);
  const r = f.run("stop");
  assert.equal(r.status, 0);
  assert.match(r.stdout, /not running/);
  assert.ok(!existsSync(join(f.dir, "state", "cezar.pid")));
  f.cleanup();
});

test("stop fails and names leftover vito containers", () => {
  const f = fixture();
  f.run("start", { KEEP_LEFTOVER: "1" });
  const r = f.run("stop", { KEEP_LEFTOVER: "1" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /container vito-cezar-rX/);
  f.cleanup();
});

test("restart stops then starts a fresh pid", () => {
  const f = fixture();
  f.run("start");
  const before = readFileSync(join(f.dir, "state", "cezar.pid"), "utf8");
  assert.equal(f.run("restart").status, 0);
  const after = readFileSync(join(f.dir, "state", "cezar.pid"), "utf8");
  assert.notEqual(before, after);
  assert.equal(f.run("status").status, 0);
  f.cleanup();
});

test("attach runs docker attach on the cockpit container", () => {
  const f = fixture();
  f.run("start");
  writeFileSync(join(f.dir, "running"), "vito-cezar-r123\n");
  const r = f.run("attach");
  assert.equal(r.status, 0);
  assert.match(r.stdout, /attached vito-cezar-r123/);
  assert.match(readFileSync(join(f.dir, "attach.args"), "utf8"), /--sig-proxy=false/);
  f.cleanup();
});

test("attach when stopped exits 3", () => {
  const f = fixture();
  assert.equal(f.run("attach").status, 3);
  f.cleanup();
});

test("an unknown command exits 2", () => {
  const f = fixture();
  assert.equal(f.run("bogus").status, 2);
  f.cleanup();
});


test("stop ignores vito containers that existed before start", () => {
  const f = fixture();
  writeFileSync(join(f.dir, "preexisting"), "vito-cezar-rOld\nvito-proxy-rOld\n");
  assert.equal(f.run("start").status, 0);
  const r = f.run("stop");
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!existsSync(join(f.dir, "state", "cezar.baseline")));
  f.cleanup();
});

test("stop still names a leftover that was not there before start", () => {
  const f = fixture();
  writeFileSync(join(f.dir, "preexisting"), "vito-cezar-rOld\n");
  f.run("start", { KEEP_LEFTOVER: "1" });
  const r = f.run("stop", { KEEP_LEFTOVER: "1" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /vito-cezar-rX/);
  assert.ok(!r.stderr.includes("rOld"));
  f.cleanup();
});

test("attach picks the cockpit this start created, not a pre-existing one", () => {
  const f = fixture();
  writeFileSync(join(f.dir, "preexisting"), "vito-cezar-rOld\n");
  f.run("start");
  writeFileSync(join(f.dir, "running"), "vito-cezar-rOld\nvito-cezar-r123\n");
  const r = f.run("attach");
  assert.match(r.stdout, /attached vito-cezar-r123/);
  f.cleanup();
});

test("stop returns promptly when the launcher becomes an unreaped zombie", () => {
  const f = fixture();
  mkdirSync(join(f.dir, "state"));
  const parent = spawn("sh", ["-c", `bash "${f.dir}/fake-cezarlaunch-cli.sh" start . & echo $! > "${f.dir}/state/cezar.pid"; exec sleep 60`], { env: f.env, stdio: "ignore" });
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && !existsSync(join(f.dir, "state", "cezar.pid"))) spawnSync("sleep", ["0.1"]);
  spawnSync("sleep", ["0.5"]);
  const t0 = Date.now();
  const r = f.run("stop");
  assert.equal(r.status, 0, r.stderr);
  assert.ok(Date.now() - t0 < 3000, "stop did not wait out the full timeout");
  parent.kill();
  f.cleanup();
});
