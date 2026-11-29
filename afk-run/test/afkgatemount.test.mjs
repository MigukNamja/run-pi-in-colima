import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { mountedTreeRefusal } from "../src/afkgatemount.mjs";
import { readEgressDenyPlan } from "../src/afksync.mjs";
import { hostEnvironmentalRefusal } from "../src/afkparkflow.mjs";
import { cpTree } from "../../harness/lib/cptree.mjs";

const REPO = join(import.meta.dirname, "..", "..");

function gitTree(dir) {
  const git = (...a) => spawnSync("git", a, { cwd: dir, encoding: "utf8" });
  git("init", "-q");
  writeFileSync(join(dir, "f.txt"), "x\n");
  git("add", "-A");
  git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "m");
  return git("rev-parse", "HEAD^{tree}").stdout.trim();
}

function fixture() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "gatemount-")));
  const wt = join(dir, "wt");
  mkdirSync(wt);
  const tree = gitTree(wt);
  return { dir, wt, tree, done: () => rmSync(dir, { recursive: true, force: true }) };
}

function withEnv(patch, fn) {
  const saved = Object.fromEntries(Object.keys(patch).map((k) => [k, process.env[k]]));
  Object.assign(process.env, patch);
  try {
    return fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

function stubDocker(dir) {
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "docker"), "#!/bin/sh\nexit 0\n");
  writeFileSync(join(bin, "unshare"), "#!/bin/sh\nexit 1\n");
  chmodSync(join(bin, "docker"), 0o755);
  chmodSync(join(bin, "unshare"), 0o755);
  return bin;
}

function fakeExec(wt, body) {
  mkdirSync(join(wt, ".github", "scripts"), { recursive: true });
  writeFileSync(join(wt, ".github", "scripts", "egress-deny.mjs"), body);
}

test("#838 the plan probe resolves the gate worktree as the mount root even when the runner's PWD is another tree", () => {
  const f = fixture();
  const other = join(f.dir, "host-main");
  mkdirSync(other);
  gitTree(other);
  try {
    cpTree(join(REPO, ".github", "scripts"), join(f.wt, ".github", "scripts"), { recursive: true });
    const deny = withEnv({ PATH: `${stubDocker(f.dir)}:${process.env.PATH}`, PWD: other, RPI_EGRESS_DENIED_NS: "", RPI_TEST_EGRESS: "" }, () => readEgressDenyPlan(f.wt));
    assert.equal(deny.plan?.mode, "docker", `the stubbed docker rung is chosen: ${JSON.stringify(deny)}`);
    assert.equal(deny.plan.root, f.wt, "the container mounts the worktree being judged, never the runner's own tree");
    assert.notEqual(deny.plan.root, other);
  } finally {
    f.done();
  }
});

test("#838 a container whose tree is the worktree's tree passes the mount check", () => {
  const f = fixture();
  try {
    fakeExec(f.wt, `process.stdout.write(${JSON.stringify(f.tree)} + "\\n");\n`);
    assert.equal(mountedTreeRefusal({ wt: f.wt, deny: { plan: { mode: "docker", root: f.wt } } }), null);
  } finally {
    f.done();
  }
});

test("#838 a container that sees a different tree refuses as plumbing, naming both trees and the plan root", () => {
  const f = fixture();
  try {
    fakeExec(f.wt, `process.stdout.write("0000000000000000000000000000000000000000\\n");\n`);
    const refusal = mountedTreeRefusal({ wt: f.wt, deny: { plan: { mode: "docker", root: "/host/main" } } });
    assert.equal(refusal.kind, "plumbing");
    assert.ok(refusal.detail.includes(f.tree), refusal.detail);
    assert.ok(refusal.detail.includes("0000000000000000000000000000000000000000"), refusal.detail);
    assert.ok(refusal.detail.includes("/host/main"), refusal.detail);
  } finally {
    f.done();
  }
});

test("#838 a container that cannot read a tree at all refuses, never passes", () => {
  const f = fixture();
  try {
    fakeExec(f.wt, `process.stderr.write("fatal: not a git repository\\n");\nprocess.exit(128);\n`);
    const refusal = mountedTreeRefusal({ wt: f.wt, deny: { plan: { mode: "docker", root: f.wt } } });
    assert.equal(refusal.kind, "plumbing");
    assert.match(refusal.mergeErr, /not a git repository/);
  } finally {
    f.done();
  }
});

test("#838 the mount check only judges the docker rung — unshare and an absent wrap share the filesystem", () => {
  const f = fixture();
  try {
    assert.equal(mountedTreeRefusal({ wt: f.wt, deny: { plan: { mode: "unshare" } } }), null);
    assert.equal(mountedTreeRefusal({ wt: f.wt, deny: { absent: true } }), null);
  } finally {
    f.done();
  }
});

test("#838 a capture refusal is not classed host-environmental — it reaches blame and repair like any ticket-attributable red", () => {
  assert.equal(hostEnvironmentalRefusal("capture"), false);
  assert.equal(hostEnvironmentalRefusal("plumbing"), true);
});
