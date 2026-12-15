import assert from "node:assert";
import { existsSync, statSync, symlinkSync, mkdirSync, readFileSync, writeFileSync, renameSync, rmSync } from "node:fs";
import { scratchDir } from "../harness/lib/tmpsweep.mjs";
import { isAbsolute, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { cpTree } from "../harness/lib/cptree.mjs";
import { findBash42 } from "../afk-run/src/afksync/afksync-suitecfg.mjs";
import { SUITE_MIN_BASH } from "../afk-run/src/afksync/afksync-base.mjs";

export const ROOT = resolve(import.meta.dirname, "..");
export const INSTALL = join(ROOT, "vito/cezar/install.sh");
export const IMAGE_INSTALL = join(ROOT, "vito/cezar/image-install.sh");

const read = (p) => {
  const text = readFileSync(join(ROOT, p), "utf8");
  assert(text.length > 0, `${p} is empty, so the pins read from it would match nothing`);
  assert(!text.includes("\uFFFD"), `${p} is not valid UTF-8, so its pins would come through as mojibake`);
  return text;
};
const lock = JSON.parse(read("package-lock.json"));
export const DEPCRUISER_PIN = lock.packages["node_modules/dependency-cruiser"].version;
export const TARGET_LOCK = `${JSON.stringify({ lockfileVersion: 3, packages: { "node_modules/dependency-cruiser": { version: DEPCRUISER_PIN } } }, null, 2)}\n`;
export const PINS = {
  gitleaks: /^GITLEAKS_VERSION=(\S+)$/m.exec(read("bin/lib/gitleakspin.sh"))[1],
  repowise: /^ARG RW_VERSION=(\S+)$/m.exec(read("bin/lib/slice/tpl/Dockerfile.afk.tpl"))[1],
  rg: /^rg\|release\|([^|]+)\|/m.exec(read("vito/cezar/lib/tools.list"))[1],
  markdown: /^MARKDOWN_VERSION=(\S+)$/m.exec(read("bin/lib/markdownpin.sh"))[1],
  zanity: /^zanity\|binary\|([^|]+)\|/m.exec(read("vito/cezar/lib/tools.list"))[1],
  fd: /^fd\|release\|([^|]+)\|/m.exec(read("vito/cezar/lib/tools.list"))[1],
  node: /^FROM node:(\d+)/m.exec(read("bin/lib/slice/tpl/Dockerfile.afk.tpl"))[1],
};

const COPIED = ["vito/cezar", ".github/scripts", "afk-run/src", "harness/lib"];

function stub(dir, name, body) {
  const file = join(dir, name);
  writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  assert((statSync(file).mode & 0o111) !== 0, `${name} is not executable, so PATH lookups would skip it and run the host tool`);
  assert(readFileSync(file, "utf8").startsWith("#!/bin/sh"), `${name} lost its shebang, so the shell would run it with the wrong interpreter`);
}

export function makeCezarinstallFixture() {
  const base = scratchDir("cezarinstall-", { cleanup: true });
  const target = join(base, "repo");
  const bin = join(base, "bin");
  const targetBin = join(target, "node_modules/.bin");
  mkdirSync(bin);
  mkdirSync(target);
  for (const rel of COPIED) cpTree(join(ROOT, rel), join(target, rel), { recursive: true });
  writeFileSync(join(target, "package-lock.json"), TARGET_LOCK);
  mkdirSync(targetBin, { recursive: true });
  writeFileSync(join(target, "node_modules/.package-lock.json"), "{}\n");
  stub(targetBin, "esbuild", 'echo 0.0.0');
  stub(targetBin, "depcruise", `echo ${DEPCRUISER_PIN}`);
  stub(bin, "gitleaks", `echo ${PINS.gitleaks}`);
  stub(bin, "repowise", `echo "repowise, version ${PINS.repowise}"`);
  stub(bin, "gh", 'echo "gh version 0"');
  stub(bin, "rg", `echo "ripgrep ${PINS.rg}"`);
  stub(bin, "fd", `echo "fd ${PINS.fd}"`);
  stub(bin, "zanity", `echo "zanity ${PINS.zanity}"`);
  stub(bin, "pi", 'echo "0.0.0"');
  stub(bin, "md2html", `echo "markdown ${PINS.markdown}"`);
  stub(bin, "dpkg-query", 'echo "install ok installed"');
  stub(bin, "jq", 'echo "jq-0"');
  stub(bin, "npm", `mkdir -p node_modules; echo '{}' > node_modules/.package-lock.json`);
  stub(bin, "node", `case "$1" in -p) echo ${PINS.node}.0.0 ;; -e) exec "${process.execPath}" "$@" ;; esac`);
  writeFileSync(join(base, "meminfo"), "MemAvailable:   16000000 kB\n");
  const installer = join(target, "vito/cezar/install.sh");
  const depcruise = join(targetBin, "depcruise");
  assert(existsSync(installer), `${installer} is missing from the copied tree, so every runInstallScript() would fail before testing anything`);
  assert(existsSync(depcruise), `${depcruise} is missing, so --check would read the host dependency-cruiser instead`);
  return { base, target, bin };
}

let bashPath;

export function suiteBash() {
  bashPath ??= (() => {
    const found = findBash42();
    assert(found.path, `no bash >= ${SUITE_MIN_BASH} on this host (the first candidate reports ${found.version || "nothing"}), so install.sh would be probed as inadequate before it runs`);
    return found.path;
  })();
  assert(
    isAbsolute(bashPath) || !bashPath.includes("/"),
    `suiteBash hands spawnSync ${bashPath} as the interpreter for install.sh; a path carrying a directory part that is not absolute resolves against whatever directory runInstallScript() happens to be in, so the suite would execute under a different bash than the one this host was probed for`,
  );
  return bashPath;
}

export function runInstallScript(fx, args, env = {}) {
  const clean = { ...process.env };
  for (const k of Object.keys(clean)) if (/proxy/i.test(k) || k === "NODE_OPTIONS") delete clean[k];
  const r = spawnSync(suiteBash(), [INSTALL, ...args, fx.target], {
    encoding: "utf8",
    env: { ...clean, PATH: `${fx.bin}:${process.env.PATH}`, CEZAR_BIN_DIR: fx.bin, CEZAR_MEMINFO: join(fx.base, "meminfo"), ...env },
  });
  assert(r.status !== null, `install.sh died on signal ${r.signal} rather than exiting, so its output cannot be trusted — rerun the command by hand to see where it stopped`);
  assert(r.stdout !== null, `spawnSync produced no stdout (it reported ${r.error?.code ?? "no spawn error"}), so install.sh never started inside the fixture — check that ${suiteBash()} exists and PATH resolves`);
  return { status: r.status, out: r.stdout, err: r.stderr };
}

const SYSTEM = ["git", "sed", "grep", "head", "tr", "sort", "cat", "dirname", "basename", "cp", "cmp", "mkdir", "awk", "mktemp", "rm", "uname", "tail", "sha256sum", "tar", "install", "curl", "env", "sh", "bash"];

export function isolatedPath(fx) {
  const dir = join(fx.base, "sys");
  const staged = join(fx.base, "sys.staging");
  rmSync(staged, { recursive: true, force: true });
  mkdirSync(staged, { recursive: true });
  try {
    for (const name of SYSTEM) {
      const r = spawnSync("sh", ["-c", `command -v ${name}`], { encoding: "utf8" });
      const found = r.stdout.trim();
      if (found.startsWith("/")) symlinkSync(found, join(staged, name));
    }
    renameSync(staged, dir);
  } catch (e) {
    rmSync(staged, { recursive: true, force: true });
    throw e;
  }
  assert(existsSync(dir), `${dir} was not created, so stub lookups would fall through to the host PATH`);
  assert(statSync(dir).isDirectory(), `${dir} is not a directory, so nothing in it can resolve`);
  return `${fx.bin}:${dir}`;
}

export { stub };
