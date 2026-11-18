import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fakeBinary } from "../../../harness/lib/fakebinary.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const PLATFORM = join(ROOT, "bin", "lib", "platform.sh");
const SAFEINSTALL = join(ROOT, "bin", "lib", "safeinstall.sh");

function sh(script) {
  return spawnSync("bash", ["-c", script], { encoding: "utf8" });
}

function scratch(fn) {
  const dir = mkdtempSync(join(tmpdir(), "safeinstall-box-"));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function shim(dir, name, body) {
  mkdirSync(join(dir, "bin"), { recursive: true });
  writeFileSync(join(dir, "bin", name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(dir, "bin", name), 0o755);
}

test("#840: a host install also lands the container platform's binary, and fails when it cannot", () => {
  scratch((dir) => {
    const plat = sh(`source ${PLATFORM}; si_platform`).stdout;
    const box = plat === "linux-x64" ? "linux-arm64" : plat.startsWith("linux") ? "linux-x64" : "linux-arm64";
    const version = "0.28.2";
    mkdirSync(join(dir, "node_modules", "esbuild"), { recursive: true });
    writeFileSync(join(dir, "node_modules", "esbuild", "package.json"), JSON.stringify({ name: "esbuild", version, optionalDependencies: { [`@esbuild/${plat}`]: version, [`@esbuild/${box}`]: version } }));
    mkdirSync(join(dir, "node_modules", "@esbuild", plat, "bin"), { recursive: true });
    writeFileSync(join(dir, "node_modules", "@esbuild", plat, "bin", "esbuild"), fakeBinary(plat));
    writeFileSync(join(dir, "node_modules", "@esbuild", plat, "package.json"), JSON.stringify({ name: `@esbuild/${plat}`, version }));
    writeFileSync(join(dir, "package-lock.json"), "{}");
    shim(dir, "npm", "exit 0");
    shim(dir, "docker", `echo ${box === "linux-x64" ? "amd64" : "arm64"}`);
    const env = { PATH: `${join(dir, "bin")}:${process.env.PATH}`, HOME: dir };
    const run = () => spawnSync("bash", [SAFEINSTALL, "host", "ci"], { cwd: dir, env, encoding: "utf8" });
    assert.notEqual(run().status, 0, "a container platform with no binary and no verifiable download must fail the install");
    const bin = join(dir, ".sandcastle", "esbuild-cache", version, box, "bin", "esbuild");
    mkdirSync(join(bin, ".."), { recursive: true });
    writeFileSync(bin, fakeBinary(box));
    chmodSync(bin, 0o755);
    const r = run();
    assert.equal(r.status, 0, r.stderr);
  });
});
