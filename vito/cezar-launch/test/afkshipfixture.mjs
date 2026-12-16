import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

export const ship = resolve("vito/cezar/lib/ship.sh");
export const realGit = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();

export function git(cwd, args) {
  const r = spawnSync(realGit, args, { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

export function repo() {
  const root = mkdtempSync(join(tmpdir(), "shippush-"));
  const origin = join(root, "origin.git");
  const work = join(root, "work");
  git(root, ["init", "--bare", "-b", "vito", origin]);
  git(root, ["clone", origin, work]);
  for (const [k, v] of [["user.name", "t"], ["user.email", "t@example.invalid"]]) git(work, ["config", k, v]);
  writeFileSync(join(work, "a"), "1");
  git(work, ["add", "a"]);
  git(work, ["commit", "-m", "init"]);
  git(work, ["push", "origin", "HEAD:vito"]);
  git(work, ["checkout", "-b", "cez/run"]);
  writeFileSync(join(work, "b"), "2");
  git(work, ["add", "b"]);
  git(work, ["commit", "-m", "#7: change"]);
  mkdirSync(join(work, "bin"));
  mkdirSync(join(work, "tmp"));
  writeFileSync(join(work, "bin", "gh"), `#!/bin/sh\n[ "$2" = create ] && echo created > "${work}/tmp/pr.created"\n[ "$2" = list ] && [ -f "${work}/tmp/pr.created" ] && echo 7\nexit 0\n`, { mode: 0o755 });
  return { root, origin, work };
}

export function shim(work, body) {
  writeFileSync(join(work, "bin", "git"), `#!/bin/sh\nn=$(cat "${work}/tmp/pushes" 2>/dev/null || echo 0)\nif [ "$1" = push ]; then echo $((n + 1)) > "${work}/tmp/pushes"; ${body}; fi\nexec ${realGit} "$@"\n`, { mode: 0o755 });
}

export function runShip(work, cmd = "publish", over = {}) {
  const env = { ...process.env, CEZ_BASE: "vito", CEZ_GITHUB_NUMBER: "7", SHIP_PUSH_BACKOFF: "0", PATH: `${join(work, "bin")}:${process.env.PATH}`, ...over };
  return spawnSync("bash", [ship, cmd], { cwd: work, encoding: "utf8", env });
}

export const refuse = (work, text) => {
  writeFileSync(join(work, "tmp", "refusal.txt"), text);
  writeFileSync(join(work, ".git", "hooks", "pre-push"), `#!/bin/sh\ncat "${join(work, "tmp", "refusal.txt")}" >&2\necho 'pre-push: push blocked - one of: zanity refused these commits.' >&2\nexit 1\n`, { mode: 0o755 });
};

export const verdict = (work) => {
  const r = runShip(work, "push-environment");
  return { status: r.status, line: (r.stdout + r.stderr).trim() };
};

export const pushes = (work) => Number(readFileSync(join(work, "tmp", "pushes"), "utf8"));
export const klass = (work) => readFileSync(join(work, "tmp", "push.class"), "utf8").trim();
export const remoteSha = (origin) => spawnSync(realGit, ["rev-parse", "refs/heads/cez/run"], { cwd: origin, encoding: "utf8" }).stdout.trim();
export const forked = (work) => git(work, ["merge-base", "HEAD", "origin/vito"]);
export const baseTip = (work) => git(work, ["rev-parse", "refs/remotes/origin/vito"]);
export const midRebase = (work) => existsSync(join(work, ".git", "rebase-merge")) || existsSync(join(work, ".git", "rebase-apply"));

export function seeder(root, origin, name) {
  const other = join(root, name);
  git(root, ["clone", origin, other]);
  for (const [k, v] of [["user.name", "o"], ["user.email", "o@example.invalid"]]) git(other, ["config", k, v]);
  return other;
}