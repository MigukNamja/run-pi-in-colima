import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const INSTALLER = resolve(import.meta.dirname, "..", "..", "bin", "init-repo.sh");
export const CLEAN_LIB = resolve(import.meta.dirname, "..", "..", "bin", "lib", "clean.sh");
export const MANIFEST = resolve(import.meta.dirname, "..", "..", "bin", "lib", "slice", "shipmanifest.sh");
export const README = resolve(import.meta.dirname, "..", "..", "README.md");

export const INSTALLER_ENTRIES = [
  "node_modules",
  ".git",
  ".sandcastle/pi-sessions/",
  ".sandcastle/logs/",
  ".sandcastle/worktrees/",
  ".sandcastle/.image-build-hash",
  ".sandcastle/.image-build-hash-afk",
];

export const CLEAN_DEVDEPS = { "@ai-hero/sandcastle": "0.12.0", tsx: "^4", zod: "^4" };

export function makeFixture({ userScript = false, userDockerignore = false, devDeps = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "clean-fixture-"));
  spawnSync("git", ["init", "-q"], { cwd: dir });
  const scripts = { afk: "bin/afk.sh", sandcastle: "npx tsx .sandcastle/main.mts" };
  if (userScript) scripts.custom = "echo user-authored";
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: "fixture", version: "1.0.0", scripts, devDependencies: devDeps }, null, 2) + "\n",
  );
  mkdirSync(join(dir, ".sandcastle"));
  writeFileSync(join(dir, ".sandcastle", "marker.txt"), "scaffold\n");
  mkdirSync(join(dir, "bin", "lib"), { recursive: true });
  writeFileSync(join(dir, "bin", "afk.sh"), "#!/usr/bin/env bash\n");
  writeFileSync(join(dir, "bin", "tui.sh"), "#!/usr/bin/env bash\n");
  writeFileSync(join(dir, "bin", "lib", "envcheck.sh"), "# shipped helper\n");
  const lines = userDockerignore ? ["# my build-context rules", "dist/", ...INSTALLER_ENTRIES] : [...INSTALLER_ENTRIES];
  writeFileSync(join(dir, ".dockerignore"), lines.join("\n") + "\n");
  return dir;
}

export function runClean(fixture) {
  return spawnSync("bash", [INSTALLER, "--clean", "--yes", fixture], {
    encoding: "utf8",
    cwd: fixture,
  });
}
export const SHIPPED_LOCK_FILES = [
  "bin/afk.sh",
  "bin/tui.sh",
  "bin/lib/envcheck.sh",
  "bin/lib/herdrrelease.sh",
  "bin/lib/image/imagebuild.sh",
  "bin/lib/image/pimirror.sh",
  "bin/lib/nodedeps.sh", "bin/lib/platform.sh", "bin/lib/safeinstall.sh",
  "bin/lib/afksync.sh",
];

export function makeLockFixture() {
  const dir = mkdtempSync(join(tmpdir(), "clean-lock-"));
  spawnSync("git", ["init", "-q"], { cwd: dir });
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify(
      {
        name: "lock-fixture",
        version: "1.0.0",
        scripts: { afk: "bin/afk.sh", sandcastle: "npx tsx .sandcastle/main.mts" },
        devDependencies: { "@ai-hero/sandcastle": "0.12.0", tsx: "^4", zod: "^4" },
      },
      null, 2,
    ) + "\n",
  );
  mkdirSync(join(dir, ".sandcastle", "pi-sessions"), { recursive: true });
  writeFileSync(join(dir, ".sandcastle", "marker.txt"), "scaffold\n");
  writeFileSync(join(dir, ".sandcastle", ".env"), "GREENPT_API_KEY=fixture-not-real\n");
  writeFileSync(join(dir, ".sandcastle", "pi-sessions", "s1.jsonl"), "{}\n");
  mkdirSync(join(dir, "bin", "lib", "image"), { recursive: true });
  for (const f of SHIPPED_LOCK_FILES) writeFileSync(join(dir, f), "#!/usr/bin/env bash\n");
  writeFileSync(join(dir, ".dockerignore"), INSTALLER_ENTRIES.join("\n") + "\n");
  return dir;
}
