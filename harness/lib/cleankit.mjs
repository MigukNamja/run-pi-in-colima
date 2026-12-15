import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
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

export function makeCleanFixture({ userScript = false, userDockerignore = false, devDeps = {} } = {}) {
  assert(devDeps !== null && typeof devDeps === "object", `makeCleanFixture was told the fixture declares ${JSON.stringify(devDeps)} as devDependencies, and that value is stringified straight into package.json — a non-object serialises away and the fixture ships no dev dependencies for the clean to remove`);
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
  assert(existsSync(join(dir, ".git")), `makeCleanFixture built ${JSON.stringify(dir)} and git init left no .git in it, and init-repo.sh refuses a directory that is not a repository — the clean would exit before removing anything and the fixture would look already clean`);
  return dir;
}

export function runClean(fixture) {
  assert(typeof fixture === "string" && fixture.length > 0, `runClean ran the installer over ${JSON.stringify(fixture)} as both its working directory and its argument, and an empty value cds into the harness directory — the --clean would run against this tree`);
  assert(existsSync(INSTALLER), `runClean invoked ${JSON.stringify(INSTALLER)} and it is not there, and bash reports a missing script as exit 127 with no output — that reads as a clean that failed for its own reason rather than as a missing installer`);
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
  assert(SHIPPED_LOCK_FILES.length > 0, `makeLockFixture ships ${JSON.stringify(SHIPPED_LOCK_FILES.length)} lock-file entries into the fixture, and an empty list leaves a repository whose manifest names files that were never written — the clean would report removing lock files that were not there and pass for the wrong reason`);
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
  assert(existsSync(join(dir, ".git")), `makeLockFixture built ${JSON.stringify(dir)} and git init left no .git in it, and init-repo.sh refuses a directory that is not a repository — the lock-file clean would exit before it removed anything`);
  return dir;
}
