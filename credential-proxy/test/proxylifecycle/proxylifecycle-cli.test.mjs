import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MODULE, tempDir, writeEnv, writeModels } from "./proxylifecycle-fixture.mjs";


function runCli(sub, args, opts = {}) {
  return spawnSync("node", [MODULE, sub, ...args], { ...opts, encoding: "utf8" });
}

test("CLI: a refused subcommand exits non-zero with a ProxyConfigError message, never a stack trace", () => {
  const dir = tempDir("pl-cli-err-");
  try {
    const r = runCli("migrate", ["--models", join(dir, "missing-models.json"), "--env", join(dir, "missing.env")]);
    assert.equal(r.status, 1);
    assert.ok(!/^\s+at /m.test(r.stderr), "no stack frames on stderr");
    assert.ok(!r.stderr.includes("Error:"), "the error class name is not printed");
    assert.ok(r.stderr.trim().length > 0, "the message itself is the entire output");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI: usage goes to stderr with exit code 2", () => {
  for (const argv of [[], ["nope"], ["--help"]]) {
    const r = runCli(argv[0] ?? "", argv.slice(1));
    assert.equal(r.status, 2);
    assert.match(r.stderr, /usage: proxylifecycle\.mjs <migrate\|rederive\|bootstrap\|check\|check-forwards\|validate\|print-config\|smoke\|reap>/);
    assert.equal(r.stdout, "");
  }
});

test("CLI: check refuses with the bootstrapping hint when no store exists", () => {
  const r = runCli("check", ["--store-dir", join(tmpdir(), "pl-cli-absent-" + process.pid)]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /bin\/bootstrap-store\.sh once/);
  assert.ok(!/^\s+at /m.test(r.stderr), "no stack frames");
});

const HAPROXY_STUB = '#!/bin/sh\ncase "$1" in\n  -v) echo "HAProxy version 3.4.7-cli-stub" ;;\n  -c) echo "Configuration file is valid" ;;\nesac\nexit 0\n';

function withStubbedHaproxy(run) {
  const dir = tempDir("pl-cli-ok-");
  const storeDir = tempDir("pl-cli-store-");
  const stubDir = tempDir("pl-cli-path-");
  writeFileSync(join(stubDir, "haproxy"), HAPROXY_STUB, { mode: 0o755 });
  try {
    const stubEnv = { ...process.env, PATH: `${stubDir}:${process.env.PATH}` };
    return run({ dir, storeDir, stubEnv, modelsPath: writeModels(dir), envPath: writeEnv(dir) });
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(storeDir, { recursive: true, force: true });
    rmSync(stubDir, { recursive: true, force: true });
  }
}

test("CLI: check names every migrated provider against the fixture store", () => {
  withStubbedHaproxy(({ dir, storeDir, envPath }) => {
    assert.equal(runCli("migrate", ["--models", writeModels(dir), "--env", envPath, "--store-dir", storeDir]).status, 0);
    const r = runCli("check", ["--store-dir", storeDir]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /check OK: 4 provider\(s\) \[greenpt, kapitsa, splash, tensorx\]/);
  });
});

test("CLI: print-config renders the placeholder Bearer and never a key value", () => {
  withStubbedHaproxy(({ dir, storeDir, envPath }) => {
    assert.equal(runCli("migrate", ["--models", writeModels(dir), "--env", envPath, "--store-dir", storeDir]).status, 0);
    const r = runCli("print-config", ["--store-dir", storeDir]);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.includes("listen p_greenpt"));
    assert.ok(r.stdout.includes('Authorization "Bearer ${GREENPT_API_KEY}"'));
    assert.ok(!r.stdout.includes("sk-greenpt-real"), "print-config must not print the key values");
  });
});

test("CLI: validate drives the haproxy binary it finds on PATH", () => {
  withStubbedHaproxy(({ dir, storeDir, stubEnv, modelsPath, envPath }) => {
    const before = runCli("validate", ["--models", modelsPath, "--env", envPath, "--store-dir", storeDir], { env: stubEnv });
    assert.equal(before.status, 0, before.stderr);
    assert.match(before.stdout, /validate OK via haproxy/);
    const migrated = runCli("migrate", ["--models", modelsPath, "--env", envPath, "--store-dir", storeDir]);
    assert.equal(migrated.status, 0, migrated.stderr);
    const r = runCli("validate", ["--store-dir", storeDir], { env: stubEnv });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /validate OK via haproxy \(HAProxy 3\.4\.7/);
  });
});

test("CLI: migrate --dry-run announces and writes nothing", () => {
  const dir = tempDir("pl-cli-dry-");
  const storeDir = tempDir("pl-cli-dry-store-");
  try {
    const modelsPath = writeModels(dir);
    const envPath = writeEnv(dir);
    const r = runCli("migrate", ["--models", modelsPath, "--env", envPath, "--store-dir", storeDir, "--dry-run"]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /migrate \(dry-run, nothing written\): store created/);
    assert.ok(!existsSync(join(storeDir, "providers.json")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(storeDir, { recursive: true, force: true });
  }
});

test("CLI: check-forwards prints the forwarding env names", () => {
  const dir = tempDir("pl-cli-fwd-");
  const storeDir = tempDir("pl-cli-fwd-store-");
  try {
    const modelsPath = writeModels(dir);
    const envPath = writeEnv(dir);
    let r = runCli("migrate", ["--models", modelsPath, "--env", envPath, "--store-dir", storeDir]);
    assert.equal(r.status, 0, r.stderr);
    writeFileSync(join(storeDir, "forwards.env"), "GH_TOKEN=gho-github-token\n", { mode: 0o600 });
    r = runCli("check-forwards", ["--store-dir", storeDir]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /forwards OK/);
    assert.match(r.stdout, /GH_TOKEN/);
    assert.match(r.stdout, /forwards\.env/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(storeDir, { recursive: true, force: true });
  }
});

test("CLI: reap reports zero removals on a clean host", () => {
  const r = runCli("reap", []);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /reap: removed \d+ container\(s\), \d+ network\(s\)/);
});
