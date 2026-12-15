import { test } from "node:test";
import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeCezarFixture } from "./cezar-fixture.mjs";

const cases = {
  dead: ["999999\n", /dead pid 999999/],
  corrupt: ["not-a-pid\n", /corrupt contents/],
  empty: ["", /corrupt contents/],
  reused: [null, /another process/],
};

for (const [name, [content, why]] of Object.entries(cases)) {
  test(`${name} pidfile: stop removes it and status then reports stopped`, () => {
    const f = makeCezarFixture();
    mkdirSync(join(f.dir, "state"));
    const pidfile = join(f.dir, "state", "cezar.pid");
    const holder = content === null ? spawn("sleep", ["30"], { stdio: "ignore" }) : null;
    writeFileSync(pidfile, holder ? `${holder.pid}\n` : content);
    const stop = f.run("stop");
    assert.equal(stop.status, 0, stop.stderr);
    assert.match(stop.stdout, why);
    assert.equal(stop.stdout.trim().split("\n").filter((l) => /pidfile/.test(l)).length, 1);
    assert.ok(!existsSync(pidfile));
    const status = f.run("status");
    assert.equal(status.status, 3);
    assert.doesNotMatch(status.stdout, /stale pidfile/);
    holder?.kill();
    f.cleanup();
  });

  test(`${name} pidfile: status removes it with one line and exits 3`, () => {
    const f = makeCezarFixture();
    mkdirSync(join(f.dir, "state"));
    const pidfile = join(f.dir, "state", "cezar.pid");
    const holder = content === null ? spawn("sleep", ["30"], { stdio: "ignore" }) : null;
    writeFileSync(pidfile, holder ? `${holder.pid}\n` : content);
    const first = f.run("status");
    assert.equal(first.status, 3);
    assert.match(first.stdout, why);
    assert.equal(first.stdout.split("\n").filter((l) => /pidfile/.test(l)).length, 1);
    assert.ok(!existsSync(pidfile));
    const second = f.run("status");
    assert.equal(second.status, 3);
    assert.doesNotMatch(second.stdout, /pidfile/);
    holder?.kill();
    f.cleanup();
  });
}

test("a missing pidfile: stop says not running and status is stopped", () => {
  const f = makeCezarFixture();
  const stop = f.run("stop");
  assert.equal(stop.status, 0);
  assert.match(stop.stdout, /^cezar not running$/m);
  assert.doesNotMatch(stop.stdout, /pidfile/);
  assert.equal(f.run("status").status, 3);
  f.cleanup();
});

test("stale pidfile handling never writes under the lease directory", () => {
  const f = makeCezarFixture();
  const leases = join(f.dir, "leases");
  mkdirSync(leases);
  writeFileSync(join(leases, "a"), '{"pid":999999}\n');
  const snap = () => readdirSync(leases).map((n) => [n, statSync(join(leases, n)).mtimeMs, readFileSync(join(leases, n), "utf8")]);
  const before = snap();
  mkdirSync(join(f.dir, "state"));
  writeFileSync(join(f.dir, "state", "cezar.pid"), "999999\n");
  f.run("status");
  writeFileSync(join(f.dir, "state", "cezar.pid"), "junk\n");
  f.run("stop");
  assert.deepEqual(snap(), before);
  f.cleanup();
});
