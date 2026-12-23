import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const ROOT = join(import.meta.dirname, "..", "..", "..");
const GATE = join(ROOT, ".github", "scripts", "paddinggate.mjs");

export const gate = (args, cwd) => {
  const r = spawnSync(process.execPath, [GATE, ...args], { cwd, encoding: "utf8" });
  return { status: r.status, out: `${r.stdout || ""}${r.stderr || ""}` };
};

export function withGitRepo(fn) {
  const dir = mkdtempSync(join(tmpdir(), "padding-"));
  try {
    const sh = (words) => spawnSync("git", words, { cwd: dir, encoding: "utf8" });
    sh(["init", "-q"]);
    sh(["config", "user.email", "t@example.com"]);
    sh(["config", "user.name", "t"]);
    fn(dir, sh);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function commitFile(dir, sh, name, text) {
  writeFileSync(join(dir, name), text);
  sh(["add", "-A"]);
  sh(["commit", "-qm", "c"]);
  return sh(["rev-parse", "HEAD"]).stdout.trim();
}