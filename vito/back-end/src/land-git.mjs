import { spawnSync } from "node:child_process";

const IDENTITY = ["-c", "user.name=vito", "-c", "user.email=vito@localhost"];

export function git(cwd, args) {
  const result = spawnSync("git", [...IDENTITY, ...args], { cwd, encoding: "utf8" });
  if (result.status !== 0) throw new Error((result.stderr || result.stdout || "git failed").trim());
  return result.stdout.trim();
}

export function tryGit(cwd, args) {
  try {
    return git(cwd, args);
  } catch {
    return null;
  }
}
