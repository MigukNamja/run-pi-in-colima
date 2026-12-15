import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { makeCezarFixture } from "./cezar-fixture.mjs";

const noLaunch = (f) => assert.ok(!existsSync(join(f.dir, "launch.args")), "launcher was run");

test("start refuses on a dirty fork tree before running the launcher", () => {
  const f = makeCezarFixture();
  writeFileSync(join(f.tree, "dirty.txt"), "x");
  const r = f.run("start");
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^cezar start refused: fork tree .* is dirty; fix: git -C .* stash/);
  assert.equal(r.stderr.trim().split("\n").length, 1);
  noLaunch(f);
  f.cleanup();
});

test("start refuses when the keyring package is absent", () => {
  const f = makeCezarFixture();
  spawnSync("rm", ["-rf", join(f.tree, "node_modules")]);
  const r = f.run("start");
  assert.equal(r.status, 1);
  assert.match(r.stderr, /has no @napi-rs\/keyring-.*fix: cd .*safeinstall\.sh host ci/);
  noLaunch(f);
  f.cleanup();
});

test("start refuses when docker is unreachable", () => {
  const f = makeCezarFixture();
  const r = f.run("start", { DOCKER_DOWN: "1" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /docker daemon not reachable; fix: colima start/);
  noLaunch(f);
  f.cleanup();
});

test("start refuses when the port already answers", async () => {
  const f = makeCezarFixture();
  const srv = createServer().listen(Number(f.env.CEZAR_PORT), "127.0.0.1");
  await new Promise((ok) => srv.once("listening", ok));
  const r = await new Promise((ok) => { import("node:child_process").then(({ spawn }) => { const c = spawn("bash", [join(import.meta.dirname, "..", "..", "cezar.sh"), "start"], { env: f.env }); let err = ""; c.stderr.on("data", (d) => (err += d)); c.on("close", (code) => ok({ code, err })); }); });
  srv.close();
  assert.equal(r.code, 1);
  assert.match(r.err, /port \d+ is already answering; fix:/);
  noLaunch(f);
  f.cleanup();
});

test("start refuses when a live cockpit holds the lease, and ignores a stale one", () => {
  const f = makeCezarFixture();
  const slot = join(f.dir, "leases", "a");
  mkdirSync(slot, { recursive: true });
  writeFileSync(join(slot, "owner.lock"), JSON.stringify({ host: "0123456789ab" }));
  writeFileSync(join(f.dir, "ids"), "0123456789abcdef\n");
  const held = f.run("start");
  assert.equal(held.status, 1);
  assert.match(held.stderr, /lease .* is held; fix:/);
  noLaunch(f);
  writeFileSync(join(f.dir, "ids"), "");
  assert.equal(f.run("start").status, 0);
  f.cleanup();
});

test("start waits for the container and the port, then reports the port", () => {
  const f = makeCezarFixture();
  const r = f.run("start");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /cezar started \(pid \d+, port \d+/);
  f.cleanup();
});

test("start times out with the log tail when the container never appears", () => {
  const f = makeCezarFixture();
  const r = f.run("start", { NO_COCKPIT: "1", CEZAR_START_TIMEOUT: "1" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /not ready after 1s/);
  assert.match(r.stderr, /last log lines/);
  f.cleanup();
});

test("start reports the log tail when the launcher dies", () => {
  const f = makeCezarFixture();
  writeFileSync(join(f.dir, "dies.sh"), "#!/usr/bin/env bash\necho boom-from-launcher\nexit 1\n");
  const r = f.run("start", { CEZAR_LAUNCH: join(f.dir, "dies.sh") });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /exited during start/);
  assert.match(r.stderr, /boom-from-launcher/);
  assert.ok(!existsSync(join(f.dir, "state", "cezar.pid")));
  f.cleanup();
});

test("a launcher that dies names what it left and writes no baseline", () => {
  const f = makeCezarFixture();
  writeFileSync(join(f.dir, "dies.sh"), "#!/usr/bin/env bash\necho vito-cezar-r5 > \"$STUB/leftover\"\nexit 1\n");
  const r = f.run("start", { CEZAR_LAUNCH: join(f.dir, "dies.sh") });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /cezar start left:[\s\S]*vito-cezar-r5/);
  assert.ok(!existsSync(join(f.dir, "state", "cezar.baseline")));
  f.cleanup();
});

test("status is non-zero when the launcher lives but the container is gone", () => {
  const f = makeCezarFixture();
  f.run("start");
  writeFileSync(join(f.dir, "running"), "");
  const r = f.run("status");
  assert.equal(r.status, 1);
  assert.match(r.stdout, /container none/);
  assert.match(r.stderr, /verdict inconsistent: launcher up=1 container=none/);
  assert.doesNotMatch(r.stdout, /verdict running/);
  f.cleanup();
});

test("status is non-zero when the container outlives a stopped launcher", () => {
  const f = makeCezarFixture();
  mkdirSync(join(f.dir, "state"));
  writeFileSync(join(f.dir, "running"), "vito-cezar-r9\n");
  const r = f.run("status");
  assert.equal(r.status, 1);
  assert.match(r.stdout, /launcher stopped/);
  assert.match(r.stdout, /container vito-cezar-r9/);
  f.cleanup();
});

test("status names a stale lease and is non-zero", () => {
  const f = makeCezarFixture();
  f.run("start");
  const slot = join(f.dir, "leases", "a");
  mkdirSync(slot, { recursive: true });
  writeFileSync(join(slot, "owner.lock"), JSON.stringify({ host: "0123456789ab" }));
  const r = f.run("status");
  assert.equal(r.status, 1);
  assert.match(r.stdout, /lease stale .*leases\/a/);
  f.cleanup();
});

test("status reports stray vito resources after the launcher is gone", () => {
  const f = makeCezarFixture();
  f.run("start", { KEEP_LEFTOVER: "1" });
  spawnSync("kill", ["-9", readFileSync(join(f.dir, "state", "cezar.pid"), "utf8").trim()]);
  writeFileSync(join(f.dir, "running"), "");
  const r = f.run("status");
  assert.equal(r.status, 1);
  assert.match(r.stdout, /stray container vito-cezar-r7/);
  f.cleanup();
});

test("stop with a dead launcher still sweeps and exits 0", () => {
  const f = makeCezarFixture();
  mkdirSync(join(f.dir, "state"));
  writeFileSync(join(f.dir, "leftover"), "vito-cezar-r4\n");
  const r = f.run("stop");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /not running/);
  assert.match(r.stdout, /removed container vito-cezar-r4/);
  assert.ok(!existsSync(join(f.dir, "state", "cezar.baseline")));
  f.cleanup();
});

test("stop waits for a lingering container to exit before the leftover check", () => {
  const f = makeCezarFixture();
  f.run("start", { KEEP_RUNNING: "1" });
  const bg = spawnSync("bash", ["-c", `(sleep 1; : > "${f.dir}/running") & bash "${join(import.meta.dirname, "..", "..", "cezar.sh")}" stop`], { env: f.env, encoding: "utf8" });
  assert.equal(bg.status, 0, bg.stderr);
  assert.match(bg.stdout, /cezar stopped/);
  assert.ok(existsSync(join(f.dir, "running")), "stop returned before the lingering container had lived out its second");
  f.cleanup();
});

test("restart refuses to start when stop left something", () => {
  const f = makeCezarFixture();
  f.run("start", { KEEP_LEFTOVER: "1" });
  writeFileSync(join(f.dir, "stuck-container"), "");
  const r = f.run("restart", { KEEP_LEFTOVER: "1" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /restart refused: stop left something/);
  assert.equal(readFileSync(join(f.dir, "launch.args"), "utf8").trim().split("\n").length, 1);
  f.cleanup();
});
