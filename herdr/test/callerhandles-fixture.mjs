import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const ROOT = resolve(import.meta.dirname, "..", "..");

export const keysOf = (value) => Object.keys(value).sort();

export const collector = () => {
  const chunks = [];
  return { stream: { write: (s) => chunks.push(s) }, text: () => chunks.join("") };
};

export const isRelease = (event, src) => event.startsWith("pane release-agent") && event.includes(`--source ${src} `);
export const isReport = (event, src) => event.startsWith("pane report-agent") && event.includes(`--source ${src} `);

export function ladderHarness(extra = {}) {
  const events = [];
  const opts = {
    paneId: "pane-ladder",
    socketPath: "",
    working: () => false,
    run: (args) => {
      events.push(args.join(" "));
      return "";
    },
    log: () => {},
    pollMs: 3_600_000,
    stabilizeMs: 3_600_000,
    ...extra,
  };
  return { events, opts };
}

export function queueFixture() {
  const dir = mkdtempSync(join(tmpdir(), "callerhandles-queue-"));
  const git = (args) => {
    const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
    return r.stdout.trim();
  };
  mkdirSync(join(dir, "bin", "lib"), { recursive: true });
  copyFileSync(join(ROOT, "bin", "lib", "afksync.sh"), join(dir, "bin", "lib", "afksync.sh"));
  copyFileSync(join(ROOT, "afk-run", "test", "fake-capture.cjs"), join(dir, "fake-capture.cjs"));
  writeFileSync(join(dir, ".gitignore"), "bin/\n.sandcastle/\n");
  git(["init", "-q", "-b", "main"]);
  git(["config", "user.email", "t@t"]);
  git(["config", "user.name", "t"]);
  writeFileSync(join(dir, "base.txt"), "base\n");
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "base"]);
  return { dir, git };
}
