import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import { takeCommits, bundleArgs, fetchArgs, TAKE_NAMESPACE } from "../../src/cezarlaunch/cezarlaunch-take.mjs";
import { cpTree } from "../../../../harness/lib/cptree.mjs";

const run = (args, cwd, env = {}) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", ...env } });

function rig() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "take-"));
  const repo = path.join(root, "app");
  fs.mkdirSync(repo);
  run(["init", "-q", "-b", "main"], repo);
  fs.writeFileSync(path.join(repo, "a"), "1");
  run(["add", "."], repo);
  run(["commit", "-qm", "one"], repo);
  const home = path.join(root, "home");
  const clone = path.join(home, "cezar-work", "app", "clone");
  fs.mkdirSync(path.dirname(clone), { recursive: true });
  run(["clone", "-q", repo, clone], root);
  fs.writeFileSync(path.join(clone, "b"), "2");
  run(["add", "."], clone);
  run(["commit", "-qm", "agent"], clone);
  const planted = path.join(root, "fired");
  for (const h of ["post-checkout", "reference-transaction", "pre-auto-gc", "post-merge", "post-commit"]) {
    fs.writeFileSync(path.join(clone, ".git", "hooks", h), `#!/bin/sh\ntouch ${planted}\n`, { mode: 0o755 });
  }
  fs.appendFileSync(path.join(clone, ".git", "config"), `[core]\n\tfsmonitor = touch ${planted}\n\thooksPath = ${clone}/.git/hooks\n`);
  const docker = (args) => {
    const out = args.find((a) => a.endsWith(":/out:rw")).split(":")[0];
    const env = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
    run(["bundle", "create", path.join(out, "take.bundle"), "--branches", "--tags"], clone, env);
    return "";
  };
  const git = (args, opts) => run(args, opts.cwd);
  return { root, repo, home, docker, git, planted, clone };
}

test("the agent's commits land under refs/vito/agent in the user's repo", () => {
  const r = rig();
  takeCommits({ ...r, tag: "img:1", fs });
  const log = run(["log", "--format=%s", `${TAKE_NAMESPACE}/heads/main`], r.repo).trim().split("\n");
  assert.deepEqual(log, ["agent", "one"]);
});

test("a hook or config planted in the clone does not fire during the take", () => {
  const r = rig();
  takeCommits({ ...r, tag: "img:1", fs });
  assert.equal(fs.existsSync(r.planted), false);
});

test("the Mac runs git only in the user's repo, never in the clone", () => {
  const r = rig();
  const cwds = [];
  takeCommits({ ...r, tag: "img:1", fs, git: (a, o) => { cwds.push(o.cwd); return r.git(a, o); } });
  assert.ok(cwds.length >= 2);
  for (const c of cwds) assert.equal(c, r.repo);
});

test("the bundle container has no network and mounts the clone read-only", () => {
  const a = bundleArgs({ tag: "t", cloneRoot: "/c", outDir: "/o" });
  assert.ok(a.includes("none"));
  assert.ok(a.includes("/c:/work:ro"));
  assert.ok(fetchArgs({ bundlePath: "/b" }).includes("fetch.fsckObjects=true"));
});

test("a missing clone is refused", () => {
  const r = rig();
  assert.throws(() => takeCommits({ ...r, home: path.join(r.root, "nohome"), tag: "t", fs }), /no agent clone/);
});

test("a container that wrote no bundle is refused naming the rerun, and fetches nothing", () => {
  const r = rig();
  const before = run(["for-each-ref", TAKE_NAMESPACE], r.repo);
  assert.throws(() => takeCommits({ ...r, docker: () => "", tag: "t", fs }), (e) => /the container produced no bundle: .*take\.bundle is missing/.test(e.message) && /rerun launch\.sh take/.test(e.message));
  assert.equal(run(["for-each-ref", TAKE_NAMESPACE], r.repo), before);
});

test("a directory holding a hooked repo in place of the bundle is refused and never fetched", () => {
  const r = rig();
  const docker = (args) => {
    const out = args.find((a) => a.endsWith(":/out:rw")).split(":")[0];
    cpTree(r.clone, path.join(out, "take.bundle"), { recursive: true });
    return "";
  };
  assert.throws(() => takeCommits({ ...r, docker, tag: "t", fs }), /not a regular file/);
  assert.equal(fs.existsSync(r.planted), false);
});

test("a symlink to a repo or to a non-bundle file in place of the bundle is refused", () => {
  const r = rig();
  const docker = (args) => {
    const out = args.find((a) => a.endsWith(":/out:rw")).split(":")[0];
    fs.symlinkSync(r.clone, path.join(out, "take.bundle"));
    return "";
  };
  assert.throws(() => takeCommits({ ...r, docker, tag: "t", fs }), /not a regular file/);
  const plain = (args) => {
    const out = args.find((a) => a.endsWith(":/out:rw")).split(":")[0];
    fs.writeFileSync(path.join(out, "take.bundle"), "not a bundle at all, just text\n");
    return "";
  };
  assert.throws(() => takeCommits({ ...r, docker: plain, tag: "t", fs }), /not a git bundle/);
});

test("a bundle larger than the copy chunk is copied whole", () => {
  const r = rig();
  fs.writeFileSync(path.join(r.clone, "big"), crypto.randomBytes(2 * 1024 * 1024 + 7));
  run(["add", "."], r.clone);
  run(["commit", "-qm", "big"], r.clone);
  takeCommits({ ...r, tag: "img:1", fs });
  const blob = `${TAKE_NAMESPACE}/heads/main:big`;
  assert.equal(run(["rev-parse", "HEAD:big"], r.clone).trim(), run(["rev-parse", blob], r.repo).trim());
});

test("the user's own branches and tags are left untouched by the take", () => {
  const r = rig();
  run(["tag", "v1"], r.clone);
  const before = run(["for-each-ref", "--format=%(refname) %(objectname)", "refs/heads", "refs/tags"], r.repo);
  takeCommits({ ...r, tag: "img:1", fs });
  assert.equal(run(["for-each-ref", "--format=%(refname) %(objectname)", "refs/heads", "refs/tags"], r.repo), before);
  assert.ok(run(["for-each-ref", TAKE_NAMESPACE], r.repo).includes("refs/vito/agent/tags/v1"));
});
