import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WARM_COMMAND, cacheState, installCacheDir, installMergedDeps, warmCache } from "../../src/afksync/afksync-mergedtree.mjs";

function rig() {
  const base = mkdtempSync(join(tmpdir(), "instcache-"));
  const root = join(base, "root");
  const counter = join(base, "count");
  mkdirSync(root);
  writeFileSync(counter, "");
  const lockIn = (dir, lock) => {
    writeFileSync(join(dir, "package-lock.json"), lock);
    writeFileSync(join(dir, "package.json"), "{}");
  };
  const worktree = (lock) => {
    const wt = mkdtempSync(join(base, "wt-"));
    mkdirSync(join(wt, ".github", "scripts"), { recursive: true });
    lockIn(wt, lock);
    writeFileSync(join(wt, ".github", "scripts", "verify-local.sh"), "[ -f node_modules/pkg/ok ] || exit 1\nexit 0\n");
    return { wt, logPath: join(wt, "gate.log") };
  };
  const warm = (lock, cmd = `printf x >> ${counter}; mkdir -p node_modules/pkg; echo ok > node_modules/pkg/ok`) => {
    lockIn(root, lock);
    return warmCache(root, { argv: ["sh", "-c", cmd] });
  };
  const gate = { timeoutSecs: 30, cacheDeps: true, installArgv: ["sh", "-c", `printf x >> ${counter}`] };
  const run = async (lock) => {
    const w = worktree(lock);
    const out = { text: "", write(s) { this.text += s; } };
    const refusal = await installMergedDeps({ ...w, gate, root, out });
    return { refusal, out: out.text, wt: w.wt };
  };
  return { base, root, run, warm, worktree, gate, installs: () => readFileSync(counter, "utf8").length, cleanup: () => rmSync(base, { recursive: true, force: true }) };
}

test("#944 a miss refuses with the warm remedy and never runs the install", async () => {
  const r = rig();
  try {
    const a = await r.run("lock-1");
    assert.equal(a.refusal.kind, "suite");
    assert.ok(a.refusal.repair.includes(WARM_COMMAND));
    assert.match(a.refusal.repair, /commits stay on afk\/staging/);
    assert.equal(r.installs(), 0);
    assert.doesNotMatch(a.out, /install/);
  } finally {
    r.cleanup();
  }
});

test("#944 a warmed cache lands without installing, creating no symlink or temp dir", async () => {
  const r = rig();
  try {
    assert.equal(r.warm("lock-1").ok, true);
    const b = await r.run("lock-1");
    assert.equal(b.refusal, null);
    assert.match(b.out, /dependencies cached/);
    assert.doesNotMatch(b.out, /install/);
    assert.equal(r.installs(), 1, "only the warm command installed");
    assert.ok(existsSync(join(b.wt, "node_modules", "pkg", "ok")));
    assert.equal(lstatSync(join(b.wt, "node_modules")).isSymbolicLink(), false);
    assert.deepEqual(readdirSync(join(r.root, ".scratch", "npm-ci-cache")).filter((n) => n.startsWith(".tmp-")), []);
  } finally {
    r.cleanup();
  }
});

test("#944 a changed lockfile is a miss", async () => {
  const r = rig();
  try {
    r.warm("lock-1");
    const b = await r.run("lock-2");
    assert.ok(b.refusal);
  } finally {
    r.cleanup();
  }
});

test("#944 a cached tree failing the deps step is discarded and refuses", async () => {
  const r = rig();
  try {
    r.warm("lock-1");
    const w = r.worktree("lock-1");
    writeFileSync(join(w.wt, ".github", "scripts", "verify-local.sh"), "exit 1\n");
    const refusal = await installMergedDeps({ ...w, gate: r.gate, root: r.root, out: { write() {} } });
    assert.equal(refusal.kind, "suite");
    assert.equal(cacheState(r.root).hit, false);
  } finally {
    r.cleanup();
  }
});

test("#944 a failed warm leaves no cache and no temp dir", () => {
  const r = rig();
  try {
    const res = r.warm("lock-1", "exit 1");
    assert.equal(res.ok, false);
    assert.equal(cacheState(r.root).hit, false);
    assert.deepEqual(readdirSync(join(r.root, ".scratch", "npm-ci-cache")), []);
  } finally {
    r.cleanup();
  }
});

test("#944 the warm key matches the sync's key", () => {
  const r = rig();
  try {
    const w = r.worktree("lock-1");
    r.warm("lock-1");
    assert.equal(cacheState(r.root).cache, installCacheDir(r.root, w.wt));
  } finally {
    r.cleanup();
  }
});

const CLI = join(import.meta.dirname, "..", "..", "src", "afksync", "afksync-mergedtree.mjs");

test("#944 the CLI check exits 1 naming the remedy on a miss and 0 on a hit", () => {
  const r = rig();
  try {
    writeFileSync(join(r.root, "package-lock.json"), "lock-1");
    const miss = spawnSync("node", [CLI, "--check"], { cwd: r.root, encoding: "utf8" });
    assert.equal(miss.status, 1);
    assert.ok(miss.stderr.includes(WARM_COMMAND));
    r.warm("lock-1");
    assert.equal(spawnSync("node", [CLI, "--check"], { cwd: r.root }).status, 0);
  } finally {
    r.cleanup();
  }
});

test("#944 the CLI without a lockfile has nothing to warm", () => {
  const r = rig();
  try {
    const out = spawnSync("node", [CLI], { cwd: r.root, encoding: "utf8" });
    assert.equal(out.status, 0);
    assert.equal(spawnSync("node", [CLI, "--check"], { cwd: r.root }).status, 0);
  } finally {
    r.cleanup();
  }
});
