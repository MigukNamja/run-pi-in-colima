import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { join } from "node:path";

export const ROOT = join(import.meta.dirname, "..", "..", "..");
export const TOOL_REL = "comment-gate/src/nocomments.mjs";
export const TOOL = join(ROOT, TOOL_REL);
export const PKG = join(ROOT, "comment-gate", "src", "nocomments");

export function scratch(name, text) {
  const dir = join(tmpdir(), `nocomments-test-${process.pid}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), text);
  return join(dir, name);
}

export function check(name, text, args = []) {
  const file = scratch(name, text);
  const r = spawnSync(process.execPath, [TOOL, "check", file, ...args], { encoding: "utf8", cwd: ROOT });
  return { status: r.status, stdout: r.stdout || "" };
}

export function fix(name, text, args = []) {
  const file = scratch(name, text);
  const r = spawnSync(process.execPath, [TOOL, "fix", file, ...args], { encoding: "utf8", cwd: ROOT });
  return { status: r.status, stdout: r.stdout || "", stderr: r.stderr || "", text: readFileSync(file, "utf8") };
}

export function flaggedLines(r) {
  return r.stdout.split("\n").filter((l) => l.includes(":")).map((l) => Number(l.split(":")[1]));
}

export function withTempRepo(fn) {
  const dir = join(tmpdir(), `nocomments-repo-${process.pid}-${Math.random().toString(36).slice(2)}`);
  const g = (args) => {
    const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
    return r.stdout;
  };
  spawnSync("git", ["init", "-q", "-b", "main", dir]);
  g(["config", "user.email", "test@example.com"]);
  g(["config", "user.name", "Test"]);
  writeFileSync(join(dir, "app.sh"), "#!/bin/sh\n# pre-existing header\necho base\n");
  g(["add", "-A"]);
  g(["commit", "-q", "-m", "base"]);
  try {
    return fn(dir, g);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function checkIn(dir, args, from, env) {
  const r = spawnSync(process.execPath, [TOOL, "check", ...args], { encoding: "utf8", cwd: from ? join(dir, from) : dir, env: env ? { ...process.env, ...env } : undefined });
  return { status: r.status, stdout: r.stdout || "", stderr: r.stderr || "" };
}
