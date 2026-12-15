import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const PREFLIGHT = resolve(import.meta.dirname, "..", "..", "cezar-preflight.sh");
const GIB = 1024 ** 3;

function rig(t, dockerBody) {
  const dir = mkdtempSync(join(tmpdir(), "cezar-vmsize-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  if (dockerBody !== undefined) {
    writeFileSync(join(dir, "docker"), `#!/usr/bin/env bash\n${dockerBody}\n`);
    chmodSync(join(dir, "docker"), 0o755);
  }
  return dir;
}

function hungDocker(dir) {
  writeFileSync(join(dir, "docker"), `#!/usr/bin/env bash\nsleep 30\n: > ${JSON.stringify(join(dir, "answered"))}\n`);
  chmodSync(join(dir, "docker"), 0o755);
}

function probe(binDir, env = {}) {
  return spawnSync("bash", ["-c", 'source "$1"; check_vm_size', "preflight", PREFLIGHT], {
    encoding: "utf8",
    env: { PATH: `${binDir}:/usr/bin:/bin`, ...env },
  });
}

test("a VM at the expected size gets no advisory", (t) => {
  const r = probe(rig(t, `echo "6 ${18 * GIB}"`));
  assert.equal(r.status, 0);
  assert.equal(r.stderr, "");
});

test("an undersized VM warns with the resize command, the profile note and the overrides", (t) => {
  const r = probe(rig(t, `echo "2 ${7 * GIB}"`));
  assert.equal(r.status, 0);
  assert.match(r.stderr, /the VM has 2 cpus and 7 GiB, expected 6 cpus and 18 GiB/);
  assert.match(r.stderr, /colima stop && colima start --cpu 6 --memory 18/);
  assert.match(r.stderr, /-p <profile>/);
  assert.match(r.stderr, /CEZAR_EXPECT_CPUS \/ CEZAR_EXPECT_MEMORY_GIB/);
});

test("the override variables move the expected size", (t) => {
  const r = probe(rig(t, `echo "2 ${7 * GIB}"`), { CEZAR_EXPECT_CPUS: "2", CEZAR_EXPECT_MEMORY_GIB: "7" });
  assert.equal(r.status, 0);
  assert.equal(r.stderr, "");
});

test("an absent docker is one advisory line and exit 0, never a refusal", (t) => {
  const r = probe(rig(t));
  assert.equal(r.status, 0);
  assert.match(r.stderr, /could not read the VM size from docker info/);
});

test("a hung docker is killed by the timeout and stays advisory", (t) => {
  const dir = rig(t);
  hungDocker(dir);
  const r = probe(dir, { CEZAR_VM_SIZE_TIMEOUT: "1" });
  assert.equal(r.status, 0);
  assert.match(r.stderr, /could not read the VM size from docker info/);
  assert.ok(!existsSync(join(dir, "answered")), "the hung docker answered, so the alarm never fired");
});

test("a non-numeric timeout falls back to the default instead of cancelling the alarm", (t) => {
  const dir = rig(t);
  hungDocker(dir);
  const r = probe(dir, { CEZAR_VM_SIZE_TIMEOUT: "abc" });
  assert.equal(r.status, 0);
  assert.match(r.stderr, /could not read the VM size from docker info/);
  assert.ok(!existsSync(join(dir, "answered")), "the hung docker answered, so the 10s default alarm never fired");
});

test("unparseable docker output is one advisory line and exit 0", (t) => {
  for (const body of ['echo "6"', 'echo "2 18.52GiB"']) {
    const r = probe(rig(t, body));
    assert.equal(r.status, 0);
    assert.match(r.stderr, /unreadable VM size/);
  }
});

test("preflight_failure runs the probe last and a mismatch never refuses the start", (t) => {
  const dir = rig(t, `echo "2 ${7 * GIB}"`);
  const r = spawnSync("bash", ["-c", 'source "$1"; check_keyring() { return 0; }; check_tree() { return 0; }; check_port() { return 0; }; check_lease() { return 0; }; check_tailscale() { return 0; }; preflight_failure', "preflight", PREFLIGHT], {
    encoding: "utf8",
    env: { PATH: `${dir}:/usr/bin:/bin` },
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /vm-size: advisory: the VM has 2 cpus and 7 GiB/);
});
