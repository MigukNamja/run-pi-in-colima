import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { cloneDir } from "../../src/cezarlaunch/cezarlaunch-clone.mjs";
import { OWNER_FILES } from "../../src/cezarlaunch/cezarlaunch-lease.mjs";
import { makeCezarFixture, SCRIPT } from "./cezar-fixture.mjs";

const SWEEP_SH = resolve(SCRIPT, "..", "cezar-sweep.sh");
const REPO = resolve(SCRIPT, "..", "..", "..");
const TOKEN = "11111111-1111-1111-1111-111111111111";
const OWNER_NAMES = ["owner.lock", `owner-record-${TOKEN}.json`, `owner-next-${TOKEN}.json`, `owner-publication-${TOKEN}.tmp`];
const OWNERS = new RegExp(OWNER_FILES);

const bash = (script, args, env = process.env) => spawnSync("bash", ["-c", script, "bash", ...args], { encoding: "utf8", env });
const DEAD_CONTAINER = "abcdef012345";
const plantSlot = (dir, host) => {
  mkdirSync(dir, { recursive: true });
  for (const n of OWNER_NAMES) writeFileSync(join(dir, n), host === null ? "{}" : JSON.stringify({ host }));
  return dir;
};
const plantLocks = (f, { hostSlot = true } = {}) => {
  const clone = plantSlot(join(cloneDir({ home: f.env.HOME, repo: REPO }), "clone", ".ai", "cezar", "server-lock"), DEAD_CONTAINER);
  const remote = plantSlot(join(f.env.CEZAR_LEASE_DIR, `remote-${"a".repeat(64)}`), DEAD_CONTAINER);
  if (!hostSlot) return { clone, remote, host: null };
  const host = plantSlot(join(f.env.CEZAR_LEASE_DIR, "interactive"), "cezars-macbook");
  writeFileSync(join(host, "runtime.json"), "{}");
  return { clone, remote, host };
};
const lockLines = (r) => r.stdout.split("\n").filter((l) => l.startsWith("removed lock ")).length;

const plant = (f, { containers = "", networks = "" } = {}) => {
  writeFileSync(join(f.dir, "preexisting"), containers);
  writeFileSync(join(f.dir, "networks"), networks);
};
const log = (f) => readFileSync(join(f.dir, "docker.log"), "utf8").trim().split("\n");
const read = (f, name) => readFileSync(join(f.dir, name), "utf8");
const MUTATING = /^(rm|network (rm|disconnect|create)|stop|kill)\b/;

test("stop and restart remove leftover containers and networks with no launcher", () => {
  for (const cmd of ["stop", "restart"]) {
    const f = makeCezarFixture();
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
  const f = makeCezarFixture();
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
  const f = makeCezarFixture();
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
  const f = makeCezarFixture();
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
  const f = makeCezarFixture();
  plant(f, { containers: "vito-other\nvito-cezar-rX\nvito-cezar-r1\nxvito-cezar-r1\n", networks: "vito-net-other\nvito-net-r1\n" });
  const r = f.run("stop");
  assert.equal(r.status, 0, r.stderr);
  const removed = log(f).filter((l) => /^rm /.test(l)).map((l) => l.split(" ").at(-1));
  assert.deepEqual(removed, ["vito-cezar-r1"]);
  assert.equal(read(f, "networks").trim(), "vito-net-other");
  f.cleanup();
});

test("containers are removed before any network", () => {
  const f = makeCezarFixture();
  plant(f, { containers: "vito-cezar-r1\nvito-proxy-r1\n", networks: "vito-net-r1\n" });
  f.run("stop");
  const calls = log(f);
  const lastRm = calls.map((l, i) => (/^rm /.test(l) ? i : -1)).reduce((a, b) => Math.max(a, b));
  const firstNet = calls.findIndex((l) => /^network rm /.test(l));
  assert.ok(lastRm < firstNet);
  f.cleanup();
});

test("a network that refuses removal is retried, then disconnected with -f", () => {
  const f = makeCezarFixture();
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
    const f = makeCezarFixture();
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
  const f = makeCezarFixture();
  plant(f, { containers: "vito-cezar-r1\n", networks: "vito-net-r1\nvito-net-r3\n" });
  writeFileSync(join(f.dir, "unremovable", "vito-net-r3"), "");
  const r = f.run("stop");
  assert.equal(r.status, 1);
  assert.match(r.stdout, /repaired 2 leftover\(s\)/);
  assert.match(r.stderr, /could not repair; see the lines above/);
  f.cleanup();
});

test("restart twice in a row on a dirty state ends running both times", () => {
  const f = makeCezarFixture();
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

test("stop clears the stale data-dir lock and the lease slot of a container that is gone", () => {
  const f = makeCezarFixture();
  plant(f, { containers: "vito-cezar-r1\n" });
  const dirs = plantLocks(f);
  const r = f.run("stop");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(lockLines(r), OWNER_NAMES.length * 2);
  assert.deepEqual(readdirSync(dirs.clone).sort(), []);
  assert.deepEqual(readdirSync(dirs.remote).sort(), []);
  assert.deepEqual(readdirSync(dirs.host).sort(), ["runtime.json", ...OWNER_NAMES].sort());
  f.cleanup();
});

test("restart clears the same locks stop does", () => {
  const f = makeCezarFixture();
  plant(f, { containers: "vito-cezar-r1\n" });
  const dirs = plantLocks(f, { hostSlot: false });
  const r = f.run("restart");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(lockLines(r), OWNER_NAMES.length * 2);
  assert.deepEqual(readdirSync(dirs.clone).sort(), []);
  assert.deepEqual(readdirSync(dirs.remote).sort(), []);
  f.cleanup();
});

test("a lease slot whose owner is not a container survives the stop sweep", () => {
  const f = makeCezarFixture();
  plant(f, { containers: "vito-cezar-r1\n" });
  const dirs = plantLocks(f);
  const r = f.run("stop");
  assert.equal(r.status, 0, r.stderr);
  assert.ok(existsSync(join(dirs.host, "owner.lock")));
  f.cleanup();
});

test("a stop that could not clear the locks does not claim a clean stop", () => {
  const f = makeCezarFixture();
  writeFileSync(join(f.dir, "ps-fails"), "1");
  plantLocks(f);
  const r = f.run("stop");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /cezar stopped, but the lockfiles are in place/);
  assert.doesNotMatch(r.stdout, /^cezar stopped$/m);
  f.cleanup();
});

test("a container the sweep cannot remove keeps its locks in place", () => {
  const f = makeCezarFixture();
  writeFileSync(join(f.dir, "preexisting"), "vito-cezar-r1\n");
  writeFileSync(join(f.dir, "running"), "vito-cezar-r1\n");
  writeFileSync(join(f.dir, "stuck-container"), "1");
  const dirs = plantLocks(f);
  const r = f.run("stop");
  assert.equal(r.status, 1);
  assert.match(r.stderr, /left the locks in place: container vito-cezar-r1 is still running/);
  for (const d of Object.values(dirs)) assert.ok(existsSync(join(d, "owner.lock")), d);
  f.cleanup();
});

test("a docker that cannot answer leaves the locks in place", () => {
  const f = makeCezarFixture();
  writeFileSync(join(f.dir, "ps-fails"), "1");
  const dirs = plantLocks(f);
  const r = f.run("stop");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /left the locks in place: docker could not be asked what is running/);
  for (const d of Object.values(dirs)) assert.ok(existsSync(join(d, "owner.lock")), d);
  f.cleanup();
});

test("a machine with no docker on the path leaves the locks in place", () => {
  const f = makeCezarFixture();
  plant(f, { containers: "vito-cezar-r1\n" });
  const dirs = plantLocks(f);
  const r = f.run("stop", { PATH: "/usr/bin:/bin" });
  assert.match(r.stderr, /left the locks in place: docker could not be asked what is running/);
  for (const d of Object.values(dirs)) assert.ok(existsSync(join(d, "owner.lock")), d);
  f.cleanup();
});

test("the sweep derives the clone lock path the way the launcher derives its clone", () => {
  const home = join(tmpdir(), "cezar-lock-home");
  const out = bash('ROOT="$1"; . "$2"; clone_lock_dir', [REPO, SWEEP_SH], { ...process.env, HOME: home });
  assert.equal(out.status, 0, out.stderr);
  assert.equal(out.stdout.trim(), join(cloneDir({ home, repo: REPO }), "clone", ".ai", "cezar", "server-lock"));
});

test("the sweep removes exactly the owner files the launcher's lease module lists", () => {
  const names = [...OWNER_NAMES, "runtime.json", "notes.txt", "owner.lock.bak", "OWNER.LOCK"];
  const out = bash('. "$1"; for n in "${@:2}"; do printf "%s %s\\n" "$n" "$(printf %s "$n" | grep -Eq "$OWNER_FILES" && echo yes || echo no)"; done', [SWEEP_SH, ...names]);
  assert.equal(out.status, 0, out.stderr);
  assert.deepEqual(out.stdout.trim().split("\n"), names.map((n) => `${n} ${OWNERS.test(n) ? "yes" : "no"}`));
});

test("status and --dry-run make no mutating docker call and still name strays", () => {
  const f = makeCezarFixture();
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
