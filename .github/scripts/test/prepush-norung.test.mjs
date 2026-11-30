import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const SKIP_LINE = /pre-push: runpath skipped — no deny rung here \(needs unshare or docker\); the landing gate on the host runs it/;

function pushWithPlan(mode) {
  const dir = mkdtempSync(join(tmpdir(), "prepush-norung-"));
  const git = (...args) => {
    const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  };
  try {
    git("init", "-q", "-b", "main");
    git("config", "user.email", "t@example.com");
    git("config", "user.name", "T");
    git("config", "commit.gpgsign", "false");
    mkdirSync(join(dir, ".githooks"));
    copyFileSync(join(ROOT, ".githooks", "pre-push"), join(dir, ".githooks", "pre-push"));
    mkdirSync(join(dir, ".github", "scripts"), { recursive: true });
    writeFileSync(join(dir, ".github", "scripts", "verify-local.sh"), '#!/usr/bin/env bash\nprintf "verify-args: %s\\n" "$*"\n');
    chmodSync(join(dir, ".github", "scripts", "verify-local.sh"), 0o755);
    writeFileSync(join(dir, ".github", "scripts", "egress-deny.mjs"), `process.stdout.write(JSON.stringify({ mode: "${mode}" }));\n`);
    writeFileSync(join(dir, "a.txt"), "1\n");
    git("add", "-A");
    git("commit", "-qm", "base");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    writeFileSync(join(dir, "a.txt"), "2\n");
    git("commit", "-qam", "change");
    const r = spawnSync("bash", [join(dir, ".githooks", "pre-push")], { cwd: dir, encoding: "utf8", input: "", env: { ...process.env, HOME: dir } });
    return `${r.stdout}${r.stderr}`;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("#1241: with no deny rung pre-push drops runpath from the steps it runs and says why", () => {
  const out = pushWithPlan("none");
  assert.match(out, SKIP_LINE);
  const args = out.match(/verify-args: (.*)/)?.[1] ?? "";
  assert.doesNotMatch(args, /--only runpath/, `runpath must not reach verify-local: ${out}`);
  assert.match(args, /--only suite --only soft/, "the other steps still run");
});

test("#1241: with a deny rung pre-push keeps runpath in the steps it runs", () => {
  const out = pushWithPlan("unshare");
  assert.doesNotMatch(out, /runpath skipped/);
  assert.match(out.match(/verify-args: (.*)/)?.[1] ?? "", /--only suite --only runpath --only soft/);
});
