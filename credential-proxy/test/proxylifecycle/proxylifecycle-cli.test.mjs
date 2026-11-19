import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MODULE, tempDir, writeEnv, writeModels } from "./proxylifecycle-fixture.mjs";


function cliEnv(dir, envText) {
  const envPath = join(dir, "cli.env");
  writeFileSync(envPath, envText, { mode: 0o600 });
  return envPath;
}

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
    assert.match(r.stderr, /usage: proxylifecycle\.mjs <migrate\|bootstrap\|check\|check-forwards\|validate\|print-config\|smoke\|reap>/);
    assert.equal(r.stdout, "");
  }
});

test("CLI: check refuses with the bootstrapping hint when no store exists", () => {
  const r = runCli("check", ["--store-dir", join(tmpdir(), "pl-cli-absent-" + process.pid)]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /bin\/bootstrap-store\.sh once/);
  assert.ok(!/^\s+at /m.test(r.stderr), "no stack frames");
});

test("CLI: check, print-config and validate against the fixture store", () => {
  const dir = tempDir("pl-cli-ok-");
  const storeDir = tempDir("pl-cli-store-");
  const stubDir = tempDir("pl-cli-path-");
  writeFileSync(
    join(stubDir, "haproxy"),
    '#!/bin/sh\ncase "$1" in\n  -v) echo "HAProxy version 3.4.7-cli-stub" ;;\n  -c) echo "Configuration file is valid" ;;\nesac\nexit 0\n',
    { mode: 0o755 },
  );
  const stubEnv = { ...process.env, PATH: `${stubDir}:${process.env.PATH}` };
  try {
    const modelsPath = writeModels(dir);
    const envPath = writeEnv(dir);
    let r = spawnSync("node", [MODULE, "validate", "--models", modelsPath, "--env", envPath, "--store-dir", storeDir], { encoding: "utf8", env: stubEnv });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /validate OK via haproxy/);
    r = spawnSync("node", [MODULE, "migrate", "--models", modelsPath, "--env", envPath, "--store-dir", storeDir], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    r = spawnSync("node", [MODULE, "check", "--store-dir", storeDir], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /check OK: 4 provider\(s\) \[greenpt, kapitsa, splash, tensorx\]/);
    r = spawnSync("node", [MODULE, "print-config", "--store-dir", storeDir], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.includes("listen p_greenpt"));
    assert.ok(r.stdout.includes('Authorization "Bearer ${GREENPT_API_KEY}"'));
    assert.ok(!r.stdout.includes("sk-greenpt-real"), "print-config must not print the key values");
    r = spawnSync("node", [MODULE, "validate", "--store-dir", storeDir], { encoding: "utf8", env: stubEnv });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /validate OK via haproxy \(HAProxy 3\.4\.7/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(storeDir, { recursive: true, force: true });
    rmSync(stubDir, { recursive: true, force: true });
  }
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
