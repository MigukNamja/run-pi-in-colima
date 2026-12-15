import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PAIR_SRC, makeInteractivesliceRepo, runInteractiveslicePhase, readBucket } from "../../../../harness/lib/interactiveslicekit.mjs";

test("#528 a symlink that survives into the staged extensions tree dies with the loose-extensions refusal", () => {
  const { dir, home } = makeInteractivesliceRepo();
  try {
    mkdirSync(join(dir, ".sandcastle", ".pi", "extensions"), { recursive: true });
    symlinkSync("./nowhere-at-all", join(dir, ".sandcastle", ".pi", "extensions", "stray-link"));
    const { r } = runInteractiveslicePhase(dir, home);
    assert.equal(r.status, 9, "the tripwire must die with the host die() (exit 9)");
    assert.match(r.stderr, /loose extensions contain symlink/, "the refusal names the surviving link");
    assert.match(r.stderr, /stray-link/, "and carries the find(1) evidence");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#528 a stale staged advisor.json is removed when the host copy is gone", () => {
  const { dir, home } = makeInteractivesliceRepo({ advisor: "absent" });
  try {
    const staged = join(dir, ".sandcastle", "advisor.json");
    writeFileSync(staged, "{\"stale\": true}\n");
    const { r } = runInteractiveslicePhase(dir, home);
    assert.equal(r.status, 0, `the run must survive an absent host advisor.json: ${r.stderr}`);
    assert.ok(!existsSync(staged), "the stale staged copy must be removed — it can no longer be refreshed from the host");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#528 skill-tool shim drift from the installer copy warns — a deliberate edit stays", () => {
  const { dir, home } = makeInteractivesliceRepo();
  try {
    mkdirSync(join(dir, ".sandcastle", ".pi", "extensions"), { recursive: true });
    writeFileSync(join(dir, ".sandcastle", ".pi", "extensions", "skill-tool.ts"), readFileSync(join(PAIR_SRC, "skill-tool.ts"), "utf8") + "\n// deliberate local edit\n");
    const { r, buckets } = runInteractiveslicePhase(dir, home);
    assert.equal(r.status, 0, `the run must survive a differing shim: ${r.stderr}`);
    assert.ok(readFileSync(join(dir, ".sandcastle", ".pi", "extensions", "skill-tool.ts"), "utf8").endsWith("// deliberate local edit\n"), "repo-owned: the local edit must survive the re-run");
    assert.match(readBucket(readFileSync(buckets, "utf8"), "warnings"), /skill-tool\.ts differs from the installer's/, "the drift must be warned about");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#528 a git-tracked staged render is untracked on the next provision, and legacy runtime-gh artifacts are cleaned", () => {
  const { dir, home } = makeInteractivesliceRepo();
  try {
    mkdirSync(join(dir, ".sandcastle", ".cache", "gh"), { recursive: true });
    writeFileSync(join(dir, ".sandcastle", "install-gh-cli.sh"), "#!/bin/sh\n");
    writeFileSync(join(dir, ".sandcastle", ".gitignore"), ".cache/\n");
    const first = runInteractiveslicePhase(dir, home);
    assert.equal(first.r.status, 0, `first provision must succeed: ${first.r.stderr}`);
    assert.ok(!existsSync(join(dir, ".sandcastle", "install-gh-cli.sh")), "the legacy installer script is removed");
    assert.ok(!existsSync(join(dir, ".sandcastle", ".cache", "gh")), "the legacy gh cache is removed");
    assert.ok(!readFileSync(join(dir, ".sandcastle", ".gitignore"), "utf8").includes(".cache/"), "the stale .cache/ entry is stripped from .gitignore");
    const git = (args) => spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    assert.equal(git(["init", "-q"]).status, 0);
    assert.equal(git(["add", ".sandcastle/advisor.json"]).status, 0);
    assert.equal(git(["add", "-f", ".sandcastle/Dockerfile"]).status, 0, "the render is force-added — the untrack arm migrates a previously-tracked Dockerfile to gitignored state");
    rmSync(join(dir, "stub", "git"), { force: true });
    const { r } = runInteractiveslicePhase(dir, home);
    assert.equal(r.status, 0, `re-provision must succeed with real git on PATH:\nstdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
    const tracked = git(["ls-files", "--", ".sandcastle/advisor.json", ".sandcastle/Dockerfile"]).stdout.trim();
    assert.equal(tracked, "", "both staged renders must be untracked (rm --cached) — the repo never bakes host config or rendered images");
    assert.ok(existsSync(join(dir, ".sandcastle", "advisor.json")) && existsSync(join(dir, ".sandcastle", "Dockerfile")), "untracking keeps the files on disk");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

