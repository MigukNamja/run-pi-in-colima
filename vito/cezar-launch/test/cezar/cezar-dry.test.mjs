import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeCezarFixture } from "./cezar-fixture.mjs";

const pidOf = (f) => readFileSync(join(f.dir, "state", "cezar.pid"), "utf8").trim();
const alive = (pid) => { try { process.kill(Number(pid), 0); return true; } catch { return false; } };

test("--help and -h print the full help to stdout and exit 0", () => {
  const f = makeCezarFixture();
  for (const flag of ["--help", "-h"]) {
    const r = f.run(flag);
    assert.equal(r.status, 0);
    assert.equal(r.stderr, "");
    for (const word of ["start", "stop", "restart", "status", "attach", "--dry-run", "exit codes", "VITO_GRANTS", "cezar.pid"]) {
      assert.ok(r.stdout.includes(word), `${flag} mentions ${word}`);
    }
  }
  assert.ok(!existsSync(join(f.dir, "state")));
  f.cleanup();
});

test("dry-run start on a ready host passes and changes nothing", () => {
  const f = makeCezarFixture();
  const r = f.run("start --dry-run");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /ok {3}docker reachable/);
  assert.match(r.stdout, /would run: bash .*start \./);
  assert.match(r.stdout, /not checked: image, keychain and secrets/);
  assert.match(r.stdout, /a live start is not proven/);
  assert.ok(!existsSync(join(f.dir, "launch.args")));
  assert.ok(!existsSync(join(f.dir, "state")));
  f.cleanup();
});

test("dry-run accepts the flag before or after the command", () => {
  const f = makeCezarFixture();
  assert.equal(f.run("--dry-run start").status, 0);
  assert.equal(f.run("start --dry-run").status, 0);
  assert.ok(!existsSync(join(f.dir, "launch.args")));
  f.cleanup();
});

test("dry-run start with the docker daemon down exits 4 naming the check", () => {
  const f = makeCezarFixture();
  const r = f.run("start --dry-run", { DOCKER_DOWN: "1" });
  assert.equal(r.status, 4);
  assert.match(r.stdout, /FAIL docker daemon not reachable/);
  assert.match(r.stdout, /1 check\(s\) failed/);
  assert.ok(!existsSync(join(f.dir, "launch.args")));
  f.cleanup();
});

test("dry-run start with a missing launcher exits 4", () => {
  const f = makeCezarFixture();
  const r = f.run("start --dry-run", { CEZAR_LAUNCH: join(f.dir, "absent.sh") });
  assert.equal(r.status, 4);
  assert.match(r.stdout, /FAIL launcher missing/);
  f.cleanup();
});

test("dry-run start while running reports no second launch and keeps the pid", () => {
  const f = makeCezarFixture();
  f.run("start");
  const pid = pidOf(f);
  const r = f.run("start --dry-run");
  assert.equal(r.status, 0);
  assert.match(r.stdout, /would not start: already running/);
  assert.equal(pidOf(f), pid);
  assert.equal(readFileSync(join(f.dir, "launch.args"), "utf8").trim().split("\n").length, 1);
  f.cleanup();
});

test("dry-run stop never signals the running launcher", () => {
  const f = makeCezarFixture();
  f.run("start");
  const pid = pidOf(f);
  const r = f.run("stop --dry-run");
  assert.equal(r.status, 0);
  assert.match(r.stdout, new RegExp(`would SIGTERM pid ${pid}`));
  assert.ok(alive(pid));
  assert.equal(f.run("status").status, 0);
  f.cleanup();
});

test("dry-run stop when stopped says it would do nothing and leaves a stale pidfile alone", () => {
  const f = makeCezarFixture();
  mkdirSync(join(f.dir, "state"));
  writeFileSync(join(f.dir, "state", "cezar.pid"), "999999\n");
  const r = f.run("stop --dry-run");
  assert.equal(r.status, 0);
  assert.match(r.stdout, /would do nothing: not running/);
  assert.match(r.stdout, /pidfile: stale/);
  assert.ok(existsSync(join(f.dir, "state", "cezar.pid")));
  f.cleanup();
});

test("dry-run stop lists what the sweep would remove", () => {
  const f = makeCezarFixture();
  writeFileSync(join(f.dir, "leftover"), "vito-cezar-r8\n");
  const r = f.run("stop --dry-run");
  assert.equal(r.status, 0);
  assert.match(r.stdout, /would remove container vito-cezar-r8/);
  f.cleanup();
});

test("dry-run restart changes nothing and keeps the pid", () => {
  const f = makeCezarFixture();
  f.run("start");
  const pid = pidOf(f);
  const r = f.run("restart --dry-run");
  assert.equal(r.status, 0);
  assert.match(r.stdout, /would SIGTERM/);
  assert.match(r.stdout, /would then start/);
  assert.equal(pidOf(f), pid);
  assert.ok(alive(pid));
  f.cleanup();
});

test("dry-run restart with docker down exits 4", () => {
  const f = makeCezarFixture();
  assert.equal(f.run("restart --dry-run", { DOCKER_DOWN: "1" }).status, 4);
  f.cleanup();
});

test("dry-run status reports the exit codes it would give and writes nothing", () => {
  const f = makeCezarFixture();
  const r = f.run("status --dry-run");
  assert.equal(r.status, 0);
  assert.match(r.stdout, /exit 0 running, 3 stopped, 1 inconsistent/);
  assert.ok(!existsSync(join(f.dir, "state")));
  f.cleanup();
});

test("dry-run attach fails when stopped and passes with a cockpit container", () => {
  const f = makeCezarFixture();
  const stopped = f.run("attach --dry-run");
  assert.equal(stopped.status, 4);
  assert.match(stopped.stdout, /attach would exit 3/);
  f.run("start");
  writeFileSync(join(f.dir, "running"), "");
  assert.equal(f.run("attach --dry-run").status, 4);
  writeFileSync(join(f.dir, "running"), "vito-cezar-r123\n");
  const ready = f.run("attach --dry-run");
  assert.equal(ready.status, 0);
  assert.match(ready.stdout, /cockpit container: vito-cezar-r123/);
  assert.ok(!readFileSync(join(f.dir, "launch.args"), "utf8").includes("attach"));
  f.cleanup();
});

test("two commands or --dry-run alone are usage errors", () => {
  const f = makeCezarFixture();
  assert.equal(f.run("start stop").status, 2);
  assert.equal(f.run("--dry-run").status, 2);
  f.cleanup();
});
