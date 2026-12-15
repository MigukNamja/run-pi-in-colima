import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
export const SRC = join(ROOT, "afk-run", "src");
export const V8TOLCOV = join(ROOT, "harness", "lib", "v8tolcov.mjs");

export function diffcovFixture() {
  const dir = mkdtempSync(join(tmpdir(), "diffcov-"));
  const git = (args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" });
  git(["init", "-q", "-b", "main"]);
  git(["config", "user.email", "t@example.invalid"]);
  git(["config", "user.name", "t"]);
  writeFileSync(join(dir, ".gitignore"), "v8out/\ncovout/\ncapture.info\nverdict.json\n.sandcastle/logs/\n");
  writeFileSync(join(dir, "base.txt"), "base\n");
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "base"]);
  return { dir, git, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

export function commitBranch(h, rel, text) {
  h.git(["checkout", "-q", "-B", "afk/staging"]);
  const abs = join(h.dir, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, text);
  h.git(["add", "-A"]);
  h.git(["commit", "-q", "-m", "landing"]);
  return h.git(["rev-parse", "afk/staging^{tree}"]).trim();
}

export function lcov(records) {
  return records
    .map(([sf, das]) =>
      ["TN:js", `SF:${sf}`, ...das.map(([l, c]) => `DA:${l},${c}`), `LF:${das.length}`, `LH:${das.filter(([, c]) => c > 0).length}`, "end_of_record"].join("\n"),
    )
    .join("\n");
}
