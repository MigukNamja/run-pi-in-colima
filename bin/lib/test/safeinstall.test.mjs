import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fakeBinary } from "../../../harness/lib/fakebinary.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const PLATFORM = join(ROOT, "bin", "lib", "platform.sh");
const SAFEINSTALL = join(ROOT, "bin", "lib", "safeinstall.sh");
const HOST_OS = process.platform === "darwin" ? "darwin" : "linux";
const OTHER_OS = HOST_OS === "darwin" ? "linux" : "darwin";

function sh(script, opts = {}) {
  return spawnSync("bash", ["-c", script], { encoding: "utf8", ...opts });
}

function scratch(fn) {
  const dir = mkdtempSync(join(tmpdir(), "safeinstall-"));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("si_binary_id names the format and architecture from the header bytes alone", () => {
  scratch((dir) => {
    for (const plat of ["linux-arm64", "linux-x64", "darwin-arm64", "darwin-x64"]) {
      writeFileSync(join(dir, plat), fakeBinary(plat));
      const r = sh(`source ${PLATFORM}; si_binary_id ${join(dir, plat)}`);
      assert.equal(r.stdout, plat);
    }
    writeFileSync(join(dir, "script"), "#!/bin/sh\nexit 0\n");
    assert.notEqual(sh(`source ${PLATFORM}; si_binary_id ${join(dir, "script")}`).status, 0, "a shell stub is not a binary");
    assert.notEqual(sh(`source ${PLATFORM}; si_binary_id ${join(dir, "missing")}`).status, 0);
  });
});

test("si_binary_ok refuses a wrong-OS binary and accepts a universal Mach-O for any darwin arch", () => {
  scratch((dir) => {
    writeFileSync(join(dir, "mac"), fakeBinary("darwin-arm64"));
    writeFileSync(join(dir, "uni"), fakeBinary("darwin-universal"));
    const ok = (f, p) => sh(`source ${PLATFORM}; si_binary_ok ${join(dir, f)} ${p}`).status === 0;
    assert.ok(ok("mac", "darwin-arm64"));
    assert.ok(!ok("mac", "linux-arm64"), "a darwin binary must not satisfy a linux reader");
    assert.ok(!ok("mac", "darwin-x64"));
    assert.ok(ok("uni", "darwin-x64"));
    assert.ok(!ok("uni", "linux-x64"));
  });
});

test("a wrong-architecture ELF is not the host's, and a Java class file is not a fat Mach-O", () => {
  scratch((dir) => {
    writeFileSync(join(dir, "elf"), fakeBinary("linux-x64"));
    const java = Buffer.alloc(64);
    java.write("cafebabe00000034", 0, "hex");
    writeFileSync(join(dir, "java"), java);
    const ok = (f, p) => sh(`source ${PLATFORM}; si_binary_ok ${join(dir, f)} ${p}`).status === 0;
    assert.ok(ok("elf", "linux-x64"));
    assert.ok(!ok("elf", "linux-arm64"), "an x64 ELF must not satisfy an arm64 reader");
    assert.notEqual(sh(`source ${PLATFORM}; si_binary_id ${join(dir, "java")}`).status, 0);
    writeFileSync(join(dir, "short"), Buffer.alloc(8));
    assert.notEqual(sh(`source ${PLATFORM}; si_binary_id ${join(dir, "short")}`).status, 0, "a truncated file is not a binary");
  });
});

test("si_expect passes on a matching OS and for host, and dies naming both sides on a mismatch", () => {
  assert.equal(sh(`source ${PLATFORM}; si_expect host t; si_expect ${HOST_OS} t`).status, 0);
  const r = sh(`source ${PLATFORM}; si_expect ${OTHER_OS} 'npm ci'`);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, new RegExp(`must run on ${OTHER_OS} but uname reports ${HOST_OS}`));
  assert.match(r.stderr, /refusing to install or download anything/);
  assert.notEqual(sh(`source ${PLATFORM}; si_expect bogus t`).status, 0);
});

function npmShim(dir, body) {
  mkdirSync(join(dir, "bin"), { recursive: true });
  writeFileSync(join(dir, "bin", "npm"), `#!/bin/sh\n${body}\n`);
  chmodSync(join(dir, "bin", "npm"), 0o755);
  return { PATH: `${join(dir, "bin")}:${process.env.PATH}`, HOME: dir };
}

test("the wrapper refuses a wrong-OS step before npm runs", () => {
  scratch((dir) => {
    const env = npmShim(dir, `echo ran > ${join(dir, "npm-ran")}`);
    const r = spawnSync("bash", [SAFEINSTALL, OTHER_OS, "ci"], { cwd: dir, env, encoding: "utf8" });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /refusing to install or download anything/);
    assert.equal(spawnSync("test", ["-e", join(dir, "npm-ran")]).status, 1, "npm must never be reached");
  });
});

test("the wrapper clears a stale ESBUILD_BINARY_PATH before npm runs", () => {
  scratch((dir) => {
    const env = npmShim(dir, `printf '%s' "\${ESBUILD_BINARY_PATH-unset}" > ${join(dir, "seen")}`);
    const r = spawnSync("bash", [SAFEINSTALL, "host", "ci"], { cwd: dir, env: { ...env, ESBUILD_BINARY_PATH: "/stale/darwin/esbuild" }, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(sh(`cat ${join(dir, "seen")}`).stdout, "unset");
  });
});

test("after the install the wrapper rejects an esbuild tree whose binary belongs to another platform", () => {
  scratch((dir) => {
    const plat = sh(`source ${PLATFORM}; si_platform`).stdout;
    const other = plat.startsWith("linux") ? "darwin-arm64" : "linux-arm64";
    mkdirSync(join(dir, "node_modules", "esbuild"), { recursive: true });
    writeFileSync(join(dir, "node_modules", "esbuild", "package.json"), JSON.stringify({ name: "esbuild", version: "0.28.2" }));
    mkdirSync(join(dir, "node_modules", "@esbuild", plat, "bin"), { recursive: true });
    writeFileSync(join(dir, "node_modules", "@esbuild", plat, "bin", "esbuild"), fakeBinary(other));
    writeFileSync(join(dir, "package-lock.json"), "{}");
    const env = npmShim(dir, "exit 0");
    const r = spawnSync("bash", [SAFEINSTALL, "host", "ci"], { cwd: dir, env, encoding: "utf8" });
    assert.notEqual(r.status, 0, "a wrong-platform binary under the host's package name must fail the install");
  });
});

test("no tracked script outside the wrapper runs a bare npm ci, install, i, it or add", () => {
  const r = spawnSync("git", ["grep", "-nE", "(^|[^a-zA-Z_./-])npm( --prefix [^ ]+)? (ci|install|i|it|add)( |$)", "--", "bin", "afk-run/src", "vito/*.sh", "vito/**/*.sh", ":!bin/lib/safeinstall.sh", ":!bin/lib/image/imagebuildlib/frontend.sh", ":!bin/lib/slice/tpl/Dockerfile.afk.tpl"], { cwd: ROOT, encoding: "utf8" });
  const hits = r.stdout.split("\n").filter((l) => l && !/npm (ci|install|i|it|add) -g|(info|warn) "|cause=|bash bin\/lib\/safeinstall/.test(l));
  assert.deepEqual(hits, [], "route the install through bin/lib/safeinstall.sh so the OS is checked");
});

test("the wrapper runs from a tree holding only the shipped manifest files", () => {
  scratch((dir) => {
    const list = sh(`source ${join(ROOT, "bin", "lib", "slice", "shipmanifest.sh")}; printf '%s\n' "\${SHIPMANIFEST_ENTRIES[@]}"`, { cwd: ROOT }).stdout.split("\n").filter((e) => /^bin\/lib\/(safeinstall|platform|nodedeps)\.sh$/.test(e));
    assert.equal(list.length, 3, "the manifest must ship the wrapper and everything it sources");
    for (const rel of list) {
      mkdirSync(join(dir, "tree", "bin", "lib"), { recursive: true });
      writeFileSync(join(dir, "tree", rel), readFileSync(join(ROOT, rel)));
    }
    const env = npmShim(dir, "exit 0");
    const r = spawnSync("bash", [join(dir, "tree", "bin", "lib", "safeinstall.sh"), OTHER_OS, "ci"], { cwd: dir, env, encoding: "utf8" });
    assert.match(r.stderr, /refusing to install or download anything/, "the shipped copy must reach its own refusal, not a missing-file error");
  });
});
