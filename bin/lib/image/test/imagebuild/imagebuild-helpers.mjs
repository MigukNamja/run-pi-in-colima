/**
 * The imagebuild suite family's one import surface (#667 cleave of
 * bin/lib/image/test/imagebuild.test.mjs): the module paths (bin/lib/image/imagebuild.sh +
 * bin/lib/image/imagebuildlib), the docker/npx/pi stub harness (stubs, runImagebuildCase,
 * calls), the hash fixture helpers and the Dockerfile/package fixtures
 * the topic siblings share. Test bodies live in the topic siblings.
 */

import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";

export const LIB = resolve(import.meta.dirname, "..", "..", "..", "..", "..", "bin", "lib", "image", "imagebuild.sh");
export const MODULES = ["build.sh", "smoke.sh", "pistate.sh"].map((f) => resolve(import.meta.dirname, "..", "..", "..", "..", "..", "bin", "lib", "image", "imagebuildlib", f));

export function stubs(dir, { withShasum = true } = {}) {
  const bin = join(dir, "bin-stub");
  rmSync(bin, { recursive: true, force: true });
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    join(bin, "docker"),
    [
      "#!/usr/bin/env bash",
      'printf \'%s\\n\' "docker $*" >> "$DOCKER_LOG"',
      'if [ "$1" = "image" ] && [ "$2" = "inspect" ]; then',
      '  if [ -n "${DOCKER_INSPECT_IDFILE:-}" ] && [ -s "$DOCKER_INSPECT_IDFILE" ]; then',
      '    sed -n "1p" "$DOCKER_INSPECT_IDFILE"',
      '    tail -n +2 "$DOCKER_INSPECT_IDFILE" > "$DOCKER_INSPECT_IDFILE.tmp" && mv "$DOCKER_INSPECT_IDFILE.tmp" "$DOCKER_INSPECT_IDFILE"',
      "  fi",
      '  exit "${DOCKER_INSPECT_EXIT:-0}"',
      "fi",
      'if [ "$1" = "rmi" ] && [ -n "${DOCKER_RMI_EXIT:-}" ]; then exit "$DOCKER_RMI_EXIT"; fi',
      'if [ "$1" = "builder" ] && [ -n "${DOCKER_PRUNE_EXIT:-}" ]; then exit "$DOCKER_PRUNE_EXIT"; fi',
      "exit 0",
    ].join("\n"),
  );
  writeFileSync(join(bin, "npx"), '#!/usr/bin/env bash\nprintf \'%s\\n\' "npx $*" >> "$NPX_LOG"\nexit 0\n');
  writeFileSync(
    join(bin, "pi"),
    [
      '#!/usr/bin/env bash',
      'if [ -n "${PI_FAIL:-}" ]; then exit 1; fi',
      'printf \'%s\\n\' "${PI_VERSION:-1.2.3}"',
    ].join("\n"),
  );
  if (withShasum && existsSync("/usr/bin/shasum")) {
    symlinkSync("/usr/bin/shasum", join(bin, "shasum"));
  }
  for (const b of ["bash", "cat", "awk", "sha256sum", "sed", "head"]) {
    if (existsSync(`/usr/bin/${b}`)) symlinkSync(`/usr/bin/${b}`, join(bin, b));
  }
  for (const f of ["docker", "npx", "pi"]) chmodSync(join(bin, f), 0o755);
  return bin;
}

export function inputs(dir) {
  writeFileSync(join(dir, "a.txt"), "alpha payload\n");
  writeFileSync(join(dir, "b.txt"), "beta payload\n");
}

export function runImagebuildCase(dir, caseScript, { withShasum = true, extraEnv = {} } = {}) {
  return spawnSync("bash", ["-euo", "pipefail", "-c", `source "$LIB" && ${caseScript}`], {
    encoding: "utf8",
    cwd: dir,
    env: {
      ...process.env,
      LIB,
      PATH: `${stubs(dir, { withShasum })}:${process.env.PATH}`,
      DOCKER_LOG: join(dir, "docker.log"),
      NPX_LOG: join(dir, "npx.log"),
      ...extraEnv,
    },
  });
}

export function calls(dir, log) {
  const f = join(dir, log);
  return existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").filter(Boolean) : [];
}

export const dockerCalls = (dir) => calls(dir, "docker.log");
export const npxCalls = (dir) => calls(dir, "npx.log");

export function ensureFixture(dir) {
  writeFileSync(join(dir, "df"), "FROM scratch\nCOPY . /app\n");
  writeFileSync(join(dir, "epi"), "#!/bin/sh\nexec \"$@\"\n");
}

export function ensureHash(dir) {
  return createHash("sha256").update(readFileSync(join(dir, "df"))).update(readFileSync(join(dir, "epi"))).digest("hex");
}

export function seedHash(dir) {
  writeFileSync(join(dir, "hashf"), ensureHash(dir) + "\n");
}

export function idSequence(dir, ids) {
  writeFileSync(join(dir, "ids"), ids.join("\n") + "\n");
  return { DOCKER_INSPECT_IDFILE: join(dir, "ids") };
}

export const BAKED = [
  "@shuhaowu/pi-tps-report",
  "pi-agentsmd",
  "pi-context-tools",
  "pi-web-access",
];

export const DF_WITH_PKGS = 'FROM x\nRUN cd /home/agent && for p in "@a/scope" "pi-two" "pi-web-access"  ; do pi install "npm:$p" --no-approve || exit 1; done\n';
export const DF_AFK = "FROM node:22-bookworm\n";

export function writePkg(home, name, json) {
  mkdirSync(join(home, ".pi", "agent", "npm", "node_modules", name), { recursive: true });
  writeFileSync(join(home, ".pi", "agent", "npm", "node_modules", name, "package.json"), json);
}

export const DF_WITH_PINNED_PKGS = (list) => `FROM x\nRUN cd /home/agent && for p in ${list} ; do pi install "npm:\$p" --no-approve || exit 1; done\n`;
