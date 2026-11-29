import { chmodSync, symlinkSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { scratchDir } from "../harness/lib/tmpsweep.mjs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { cpTree } from "../harness/lib/cptree.mjs";

export const ROOT = resolve(import.meta.dirname, "..");
export const INSTALL = join(ROOT, "vito/cezar/install.sh");
export const IMAGE_INSTALL = join(ROOT, "vito/cezar/image-install.sh");

const read = (p) => readFileSync(join(ROOT, p), "utf8");
export const PINS = {
  gitleaks: /^GITLEAKS_VERSION=(\S+)$/m.exec(read("bin/lib/gitleakspin.sh"))[1],
  repowise: /^ARG RW_VERSION=(\S+)$/m.exec(read("bin/lib/slice/tpl/Dockerfile.afk.tpl"))[1],
  node: /^FROM node:(\d+)/m.exec(read("bin/lib/slice/tpl/Dockerfile.afk.tpl"))[1],
};

const COPIED = ["vito/cezar", ".github/scripts", "afk-run/src", "harness/lib"];

function stub(dir, name, body) {
  writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(dir, name), 0o755);
}

export function makeFixture() {
  const base = scratchDir("cezarinstall-");
  const target = join(base, "repo");
  const bin = join(base, "bin");
  mkdirSync(bin);
  mkdirSync(target);
  for (const rel of COPIED) cpTree(join(ROOT, rel), join(target, rel), { recursive: true });
  writeFileSync(join(target, "package-lock.json"), "{}\n");
  mkdirSync(join(target, "node_modules/.bin"), { recursive: true });
  writeFileSync(join(target, "node_modules/.package-lock.json"), "{}\n");
  stub(join(target, "node_modules/.bin"), "esbuild", 'echo 0.0.0');
  stub(bin, "gitleaks", `echo ${PINS.gitleaks}`);
  stub(bin, "repowise", `echo "repowise, version ${PINS.repowise}"`);
  stub(bin, "gh", 'echo "gh version 0"');
  stub(bin, "rg", 'echo "ripgrep 15.2.0"');
  stub(bin, "fd", 'echo "fd 10.5.0"');
  stub(bin, "pi", 'echo "0.0.0"');
  stub(bin, "dpkg-query", 'echo "install ok installed"');
  stub(bin, "jq", 'echo "jq-0"');
  stub(bin, "unshare", "exit 0");
  stub(bin, "node", `case "$1" in -p) echo ${PINS.node}.0.0 ;; esac`);
  writeFileSync(join(base, "meminfo"), "MemAvailable:   16000000 kB\n");
  return { base, target, bin };
}

export function run(fx, args, env = {}) {
  const clean = { ...process.env };
  for (const k of Object.keys(clean)) if (/proxy/i.test(k) || k === "NODE_OPTIONS") delete clean[k];
  const r = spawnSync("/bin/bash", [INSTALL, ...args, fx.target], {
    encoding: "utf8",
    env: { ...clean, PATH: `${fx.bin}:${process.env.PATH}`, CEZAR_BIN_DIR: fx.bin, CEZAR_MEMINFO: join(fx.base, "meminfo"), ...env },
  });
  return { status: r.status, out: r.stdout, err: r.stderr };
}

const SYSTEM = ["git", "sed", "grep", "head", "tr", "sort", "cat", "dirname", "basename", "cp", "cmp", "mkdir", "awk", "mktemp", "rm", "uname", "tail", "sha256sum", "tar", "install", "curl", "env", "sh"];

export function isolatedPath(fx) {
  const dir = join(fx.base, "sys");
  mkdirSync(dir, { recursive: true });
  for (const name of SYSTEM) {
    const r = spawnSync("sh", ["-c", `command -v ${name}`], { encoding: "utf8" });
    const found = r.stdout.trim();
    if (found.startsWith("/")) symlinkSync(found, join(dir, name));
  }
  return `${fx.bin}:${dir}`;
}

export { stub };
