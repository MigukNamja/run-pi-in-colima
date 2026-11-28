import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const SCRIPT = resolve(import.meta.dirname, "..", "cezar.sh");

const LAUNCHER = `#!/usr/bin/env bash
echo "$@" >> "$STUB/launch.args"
echo vito-cezar-rX > "$STUB/leftover"
trap 'if [ -z "$KEEP_LEFTOVER" ]; then : > "$STUB/leftover"; fi; exit 0' TERM
while true; do sleep 0.1; done
`;

const DOCKER = `#!/usr/bin/env bash
case "$1" in
  ps) if [ "$2" = "-a" ]; then sed 's/^/container /' "$STUB/leftover"; else cat "$STUB/running" 2>/dev/null; fi ;;
  network) exit 0 ;;
  attach) echo "attached $2" ;;
esac
`;

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "cezar-"));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(dir, "fake-cezarlaunch-cli.sh"), LAUNCHER);
  writeFileSync(join(bin, "docker"), DOCKER);
  chmodSync(join(bin, "docker"), 0o755);
  writeFileSync(join(dir, "leftover"), "");
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    STUB: dir,
    CEZAR_STATE_DIR: join(dir, "state"),
    CEZAR_LAUNCH: join(dir, "fake-cezarlaunch-cli.sh"),
    CEZAR_LEASE_DIR: join(dir, "leases"),
    CEZAR_START_WAIT: "1",
    CEZAR_STOP_WAIT: "5",
  };
  const run = (cmd, extra = {}) => spawnSync("bash", [SCRIPT, cmd], { encoding: "utf8", env: { ...env, ...extra } });
  return { dir, env, run, cleanup: () => { run("stop"); rmSync(dir, { recursive: true, force: true }); } };
}

test("start twice launches one instance", () => {
  const f = fixture();
  assert.equal(f.run("start").status, 0);
  const second = f.run("start");
  assert.equal(second.status, 0);
  assert.match(second.stdout, /already running/);
  const launches = readFileSync(join(f.dir, "launch.args"), "utf8").trim().split("\n");
  assert.equal(launches.length, 1);
  assert.match(launches[0], /^start \. --grant GH_TOKEN /);
  f.cleanup();
});

test("status is 0 while running, 3 after stop", () => {
  const f = fixture();
  f.run("start");
  const up = f.run("status");
  assert.equal(up.status, 0);
  assert.match(up.stdout, /running pid \d+/);
  assert.match(up.stdout, /port 127\.0\.0\.1:4321/);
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
