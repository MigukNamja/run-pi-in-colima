import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export function seededRepo({ dir, files }) {
  const git = (argv) => {
    const r = spawnSync("git", ["-C", dir, ...argv], { encoding: "utf8" });
    assert.equal(r.status, 0, `git ${argv.join(" ")} failed: ${r.stderr}`);
    return r.stdout.trim();
  };
  for (const [rel, text] of Object.entries(files)) {
    const abs = join(dir, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, text);
  }
  git(["init", "-q", "-b", "main"]);
  git(["config", "user.email", "t@t"]);
  git(["config", "user.name", "t"]);
  git(["add", "-A", "-f"]);
  git(["commit", "-q", "-m", "fixture"]);
  return { git, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
