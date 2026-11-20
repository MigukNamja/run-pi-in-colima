import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installCacheDir, installMergedDeps } from "../../src/afksync/afksync-mergedtree.mjs";

function rig({ depsOk = () => true } = {}) {
  const base = mkdtempSync(join(tmpdir(), "instcache-"));
  const root = join(base, "root");
  const counter = join(base, "count");
  const depsFlag = join(base, "depsfail");
  mkdirSync(root);
  writeFileSync(counter, "");
  const worktree = (lock) => {
    const wt = mkdtempSync(join(base, "wt-"));
    mkdirSync(join(wt, ".github", "scripts"), { recursive: true });
    writeFileSync(join(wt, "package-lock.json"), lock);
    writeFileSync(join(wt, ".github", "scripts", "verify-local.sh"), `[ -e ${depsFlag} ] && { [ "$(cat ${depsFlag})" = always ] && exit 1; rm ${depsFlag}; exit 1; }\n[ -f node_modules/pkg/ok ] || exit 1\nexit 0\n`);
    return { wt, logPath: join(wt, "gate.log") };
  };
  const installCmd = `printf x >> ${counter}; mkdir -p node_modules/pkg; echo ok > node_modules/pkg/ok`;
  const gate = { timeoutSecs: 30, installArgv: ["sh", "-c", installCmd] };
  const run = async (lock, out = { text: "", write(s) { this.text += s; } }) => {
    const w = worktree(lock);
    const refusal = await installMergedDeps({ ...w, gate, root, out });
    return { refusal, out: out.text, wt: w.wt };
  };
  return { base, root, run, gate, worktree, installCmd, installs: () => readFileSync(counter, "utf8").length, failDeps: (mode) => writeFileSync(depsFlag, mode), cleanup: () => rmSync(base, { recursive: true, force: true }) };
}

test("#902 an unchanged lockfile installs once; the second landing is cached and creates no symlink", async () => {
  const r = rig();
  try {
    const a = await r.run("lock-1");
    assert.equal(a.refusal, null);
    assert.match(a.out, /dependencies installed/);
    const b = await r.run("lock-1");
    assert.equal(b.refusal, null);
    assert.match(b.out, /dependencies cached/);
    assert.equal(r.installs(), 1);
    assert.ok(existsSync(join(b.wt, "node_modules", "pkg", "ok")));
    assert.equal(lstatSync(join(b.wt, "node_modules")).isSymbolicLink(), false);
    assert.equal(lstatSync(join(b.wt, "node_modules", "pkg")).isSymbolicLink(), false);
    assert.deepEqual(readdirSync(join(r.root, ".scratch", "npm-ci-cache")).filter((n) => n.startsWith(".tmp-")), []);
  } finally {
    r.cleanup();
  }
});

test("#902 a changed lockfile is a miss and reinstalls", async () => {
  const r = rig();
  try {
    await r.run("lock-1");
    const b = await r.run("lock-2");
    assert.match(b.out, /dependencies installed/);
    assert.equal(r.installs(), 2);
  } finally {
    r.cleanup();
  }
});

test("#902 a cached tree failing the deps step is discarded and reinstalled once", async () => {
  const r = rig();
  try {
    await r.run("lock-1");
    r.failDeps("once");
    const b = await r.run("lock-1");
    assert.equal(b.refusal, null);
    assert.match(b.out, /dependencies installed/);
    assert.equal(r.installs(), 2);
  } finally {
    r.cleanup();
  }
});

test("#902 a deps step that keeps failing refuses after the one reinstall", async () => {
  const r = rig();
  try {
    await r.run("lock-1");
    r.failDeps("always");
    const b = await r.run("lock-1");
    assert.equal(b.refusal.kind, "suite");
    assert.equal(r.installs(), 2);
    const c = await r.run("lock-1");
    assert.ok(c.refusal);
    assert.equal(r.installs(), 3, "the failed entry was discarded, never stored");
  } finally {
    r.cleanup();
  }
});

test("#902 a cache store that cannot copy leaves no cache and no temp dir, and the landing still passes", async () => {
  const r = rig();
  try {
    r.gate.installArgv = ["sh", "-c", `${r.installCmd}; echo x > node_modules/pkg/locked; chmod 000 node_modules/pkg/locked`];
    const a = await r.run("lock-1");
    assert.equal(a.refusal, null);
    const dir = join(r.root, ".scratch", "npm-ci-cache");
    assert.deepEqual(readdirSync(dir), []);
  } finally {
    r.cleanup();
  }
});

test("#902 a cache entry that cannot be copied is discarded and the tree reinstalls", async () => {
  const r = rig();
  try {
    const w = r.worktree("lock-1");
    const cache = installCacheDir(r.root, w.wt);
    mkdirSync(join(cache, "node_modules", "pkg"), { recursive: true });
    writeFileSync(join(cache, "node_modules", "pkg", "ok"), "ok");
    writeFileSync(join(cache, "node_modules", "pkg", "locked"), "x", { mode: 0o000 });
    const refusal = await installMergedDeps({ ...w, gate: r.gate, root: r.root, out: { write() {} } });
    assert.equal(refusal, null);
    assert.equal(r.installs(), 1);
  } finally {
    r.cleanup();
  }
});

test("#902 a cache location that cannot be created is skipped without failing the landing, whoever runs it", async () => {
  const r = rig();
  try {
    mkdirSync(join(r.root, ".scratch"), { recursive: true });
    writeFileSync(join(r.root, ".scratch", "npm-ci-cache"), "not a directory");
    const a = await r.run("lock-1");
    assert.equal(a.refusal, null);
    assert.equal(r.installs(), 1);
  } finally {
    r.cleanup();
  }
});

test("#902 a cache entry that collides with the tree is discarded and reinstalled, whoever runs it", async () => {
  const r = rig();
  try {
    const w = r.worktree("lock-1");
    const cache = installCacheDir(r.root, w.wt);
    mkdirSync(join(cache, "node_modules", "pkg"), { recursive: true });
    writeFileSync(join(cache, "node_modules", "pkg", "ok"), "ok");
    writeFileSync(join(w.wt, "node_modules"), "a file in the way");
    const refusal = await installMergedDeps({ ...w, gate: r.gate, root: r.root, out: { write() {} } });
    assert.equal(refusal, null);
    assert.equal(r.installs(), 1);
  } finally {
    r.cleanup();
  }
});
