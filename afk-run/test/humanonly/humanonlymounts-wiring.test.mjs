/**
 * Seam: afk-run/src/humanonlymounts.mjs — the mount list and the provider
 * wrapper that put the read-only lock on the AFK sandbox (#698).
 *
 * Every locked path becomes one read-only bind from its host copy to the same
 * sandbox path, appended after the mounts the runner already passes, and a
 * declared path missing from the tree refuses the sandbox instead of silently
 * mounting nothing. The wrapper returns exactly the provider the real factory
 * builds: the dependency resolves user mounts at construction and keeps its
 * `create` closed over that list, so extending the options is the one
 * extension point that exists.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { humanOnlyMounts, lockfileMounts, humanOnlySandbox, reviewChainMounts, SANDBOX_ROOT, SET_REL } from "../../src/humanonlymounts.mjs";

function chainFixture(repoDir) {
  const home = mkdtempSync(join(tmpdir(), "chainhome-"));
  mkdirSync(join(repoDir, ".sandcastle", ".pi", "extensions", "subagent"), { recursive: true });
  writeFileSync(join(repoDir, ".sandcastle", ".pi", "extensions", "skill-tool.ts"), "x");
  writeFileSync(join(repoDir, ".sandcastle", ".pi", "extensions", "subagent", "index.ts"), "x");
  mkdirSync(join(home, ".agents", "skills", "code-review"), { recursive: true });
  writeFileSync(join(home, ".agents", "skills", "code-review", "SKILL.md"), "x");
  mkdirSync(join(home, ".pi", "agent", "agents"), { recursive: true });
  writeFileSync(join(home, ".pi", "agent", "agents", "reviewer.md"), "x");
  return home;
}

function fixtureRepo({ declared, files = [], dirs = [] }) {
  const dir = mkdtempSync(join(tmpdir(), "humanonly-"));
  const git = (...args) => {
    const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
    return r.stdout.trim();
  };
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@t");
  git("config", "user.name", "t");
  writeFileSync(join(dir, "base.txt"), "base\n");
  mkdirSync(join(dir, "vito", "front-end"), { recursive: true });
  writeFileSync(join(dir, "package-lock.json"), "{}\n");
  writeFileSync(join(dir, "vito", "front-end", "package-lock.json"), "{}\n");
  for (const d of dirs) mkdirSync(join(dir, d), { recursive: true });
  for (const f of files) {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    writeFileSync(join(dir, f), "#!/bin/sh\n");
  }
  const setPath = join(dir, SET_REL);
  mkdirSync(dirname(setPath), { recursive: true });
  writeFileSync(setPath, `${JSON.stringify({ note: "fixture", paths: declared.map((path) => ({ path, reason: "fixture" })) }, null, 2)}\n`);
  git("add", "-A", "-f");
  git("commit", "-q", "-m", "fixture");
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("#698: every mount is a read-only bind from the host copy to its sandbox path", () => {
  const repo = fixtureRepo({ declared: ["lib/one.sh", "other/three.sh"], files: ["lib/one.sh", "other/three.sh", "other/keep.sh"], dirs: ["lib", "other"] });
  try {
    const mounts = humanOnlyMounts({ tree: repo.dir });
    assert.deepEqual(mounts.map((m) => m.sandboxPath).sort(), [`${SANDBOX_ROOT}/lib`, `${SANDBOX_ROOT}/other/three.sh`]);
    for (const m of mounts) {
      assert.equal(m.readonly, true, `${m.sandboxPath} must be read-only`);
      assert.equal(m.hostPath, join(repo.dir, m.sandboxPath.slice(SANDBOX_ROOT.length + 1)), "the host side is the declared path's host copy");
    }
    rmSync(join(repo.dir, "other", "three.sh"));
    assert.throws(() => humanOnlyMounts({ tree: repo.dir }), /other\/three\.sh/, "a declared path missing from the host tree must refuse the sandbox, never silently drop the lock");
  } finally {
    repo.cleanup();
  }
});

test("#698: the provider wrapper hands the real factory the locks appended to the options the runner already passes", () => {
  const repo = fixtureRepo({ declared: ["lib/one.sh"], files: ["lib/one.sh"], dirs: ["lib"] });
  try {
    const calls = [];
    const built = { name: "docker", sandboxHomedir: "/home/agent", env: {} };
    const docker = (opts) => {
      calls.push(opts);
      return built;
    };
    const outbox = { hostPath: ".sandcastle/outbox", sandboxPath: "/home/agent/outbox" };
    const home = chainFixture(repo.dir);
    const provider = humanOnlySandbox({ docker, tree: repo.dir, home, humanOnly: true, imageName: "img", mounts: [outbox], network: "net" });
    assert.equal(provider, built, "the runner's provider is exactly what the real factory builds — no wrapper object with an invented create");
    assert.equal(calls.length, 1, "one construction, at startup, so resolveUserMounts sees every lock's hostPath");
    assert.equal(calls[0].imageName, "img");
    assert.equal(calls[0].network, "net");
    assert.deepEqual(calls[0].mounts[0], outbox, "the runner's own mounts stay first and unchanged");
    assert.deepEqual(calls[0].mounts.slice(1), [{ hostPath: join(repo.dir, "lib"), sandboxPath: `${SANDBOX_ROOT}/lib`, readonly: true }, ...lockfileMounts({ tree: repo.dir }), ...reviewChainMounts({ tree: repo.dir, home })]);
  } finally {
    repo.cleanup();
  }
});

test("#716: the sandbox mounts the skill tool, the subagent extension, the code-review skill and the reviewer agent read-only at the paths pi and the skill tool read", () => {
  const repo = fixtureRepo({ declared: ["lib/one.sh"], files: ["lib/one.sh"], dirs: ["lib"] });
  try {
    const home = chainFixture(repo.dir);
    const mounts = reviewChainMounts({ tree: repo.dir, home });
    assert.deepEqual(
      mounts.map((m) => [m.sandboxPath, m.readonly]),
      [
        ["/home/agent/.pi/agent/extensions/skill-tool.ts", true],
        ["/home/agent/.pi/agent/extensions/subagent", true],
        ["/home/agent/.agents/skills/code-review", true],
        ["/home/agent/.pi/agent/agents/reviewer.md", true],
      ],
    );
    assert.equal(mounts[0].hostPath, join(repo.dir, ".sandcastle", ".pi", "extensions", "skill-tool.ts"), "extensions come from the host tree, never the session worktree");
  } finally {
    repo.cleanup();
  }
});

test("#716: a missing piece of the review chain refuses the sandbox and names every missing piece", () => {
  const repo = fixtureRepo({ declared: ["lib/one.sh"], files: ["lib/one.sh"], dirs: ["lib"] });
  try {
    const home = mkdtempSync(join(tmpdir(), "chainhome-"));
    assert.throws(
      () => reviewChainMounts({ tree: repo.dir, home }),
      (err) => /skill tool/.test(err.message) && /subagent extension/.test(err.message) && /code-review skill/.test(err.message) && /reviewer agent/.test(err.message),
    );
    assert.throws(() => humanOnlySandbox({ docker: () => ({}), tree: repo.dir, home }), /incomplete on this host/);
  } finally {
    repo.cleanup();
  }
});
