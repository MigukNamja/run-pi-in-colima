import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const LIB = resolve(import.meta.dirname, "..", "..", "..", "..", "..", "bin", "lib", "image", "pimirror.sh");
export const IMAGEBUILD = resolve(import.meta.dirname, "..", "..", "..", "..", "..", "bin", "lib", "image", "imagebuild.sh");

export function runPimirrorScript(script, { home = tmpdir(), env = {}, noPi = false } = {}) {
  const full = [
    "set -euo pipefail",
    `source ${JSON.stringify(LIB)}`,
    script,
  ].join("\n");
  const pathEnv = noPi ? "/usr/bin:/bin" : process.env.PATH;
  return spawnSync("bash", ["-c", full], {
    encoding: "utf8",
    env: { ...process.env, HOME: home, PATH: pathEnv, ...env },
  });
}

export function fakeHome(dir, pkgs) {
  const home = join(dir, "home");
  const script = Object.entries(pkgs)
    .map(([pkg, ver]) => {
      const d = join(home, ".pi", "agent", "npm", "node_modules", pkg);
      return `mkdir -p ${JSON.stringify(d)} && printf '%s\\n' ${JSON.stringify(JSON.stringify({ name: pkg, version: ver }) + "\\n")} > ${JSON.stringify(join(d, "package.json"))}`;
    })
    .join(" && ");
  if (script) {
    const r = spawnSync("bash", ["-c", script], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
  }
  return home;
}

export const cliLine = (spec) => `RUN npm install -g ${spec}`;
export const listLine = (list) =>
  `RUN cd /home/agent && for p in ${list} ; do pi install "npm:$p" --no-approve || exit 1; done`;
export const dockerfile = (list, cli = "@earendil-works/pi-coding-agent") =>
  [
    "FROM node:22-bookworm",
    "# Install pi coding agent (run as root before USER agent)",
    cliLine(cli),
    "",
    "# Extensions baked into the image at pi user scope.",
    listLine(list),
    "",
    'CMD ["sleep", "infinity"]',
    "",
  ].join("\n");

export function makeDf(dir, name, content) {
  const p = join(dir, name);
  writeFileSync(p, content);
  return p;
}

export function hostSettings(home, content) {
  const d = join(home, ".pi", "agent");
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, "settings.json"), content);
  return home;
}

export function stubPi(dir, version) {
  const stub = join(dir, "stub");
  mkdirSync(stub, { recursive: true });
  writeFileSync(join(stub, "pi"), `#!/usr/bin/env bash\necho "${version}"\n`);
  chmodSync(join(stub, "pi"), 0o755);
  return stub;
}
