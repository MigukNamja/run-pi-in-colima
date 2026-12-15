import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const MODULE = resolve(import.meta.dirname, "..", "..", "..", "..", "bin", "lib", "afkreport.sh");
export const RULE = "━".repeat(55);

export function makeAfkreportRepo() {
  const dir = mkdtempSync(join(tmpdir(), "afkreport-"));
  const git = (argv) => {
    const r = spawnSync("git", argv, { cwd: dir, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${argv.join(" ")} failed: ${r.stderr}`);
    return r.stdout.trim();
  };
  git(["init", "-q"]);
  git(["symbolic-ref", "HEAD", "refs/heads/main"]);
  git(["config", "user.email", "test@example.com"]);
  git(["config", "user.name", "test"]);
  writeFileSync(join(dir, "seed.txt"), "seed\n");
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "seed"]);
  return { dir, git };
}

export function runAfkreportScript(repo, script, { stub = null, env = {} } = {}) {
  const e = { ...process.env };
  if (stub) e.PATH = `${stub}:${process.env.PATH}`;
  Object.assign(e, env);
  return spawnSync(
    "bash",
    ["-c", `set -euo pipefail\nsource ${JSON.stringify(MODULE)}\n${script}`],
    { cwd: repo, encoding: "utf8", env: e },
  );
}

export const NO_GH = mkdtempSync(join(tmpdir(), "afkreport-nogh-"));
writeFileSync(join(NO_GH, "gh"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });

export function makeStub(dir, body) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "gh"), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return dir;
}

export const banner = (text, detail = "") => `\n${RULE}\n${text}\n${detail ? `    ${detail}\n` : ""}${RULE}\n\n`;
