import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ensureClone, cloneDir, seedArgs } from "../../src/cezarlaunch/cezarlaunch-clone.mjs";

function rig({ wip = "", origin = "" } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "clone-home-"));
  const gitCalls = [];
  const dockerCalls = [];
  const git = (args, opts) => { gitCalls.push({ args, cwd: opts.cwd }); return args[0] === "status" ? (wip ? " M file\n" : "") : args[0] === "stash" ? wip : args[0] === "symbolic-ref" ? "main\n" : args[0] === "remote" ? (origin ? `${origin}\n` : (() => { throw Object.assign(new Error("fatal: No such remote 'origin'"), { status: 2 }); })()) : ""; };
  const docker = (args) => {
    dockerCalls.push(args);
    const work = args[args.indexOf(args.find((a) => a.endsWith(":/work:rw")))].split(":")[0];
    fs.mkdirSync(path.join(work, "clone", ".git"), { recursive: true });
    fs.writeFileSync(path.join(work, "clone", "marker"), "agent work");
    return "";
  };
  return { home, git, docker, gitCalls, dockerCalls, repo: "/Users/m/projects/app" };
}

test("the clone is created under ~/cezar-work and seeded through a bundle and the image", () => {
  const r = rig({ wip: "c".repeat(40) });
  const out = ensureClone({ ...r, tag: "img:1", fs });
  assert.equal(out.created, true);
  assert.equal(out.carriedWip, true);
  assert.equal(out.dir, path.join(r.home, "cezar-work", "app", "clone"));
  assert.ok(fs.existsSync(path.join(out.dir, ".git")));
  assert.equal(r.dockerCalls.length, 1);
  assert.ok(r.dockerCalls[0].includes("none"));
  assert.ok(r.dockerCalls[0].some((a) => a.endsWith(":/seed:ro")));
  assert.ok(r.gitCalls.some((c) => c.args[0] === "bundle"));
  assert.ok(r.gitCalls.some((c) => c.args[0] === "update-ref" && c.args[1] === "-d"));
});

test("a clean tracked tree skips git stash create, so a git that exits 1 on nothing to stash cannot fail the seed", () => {
  const r = rig();
  ensureClone({ ...r, tag: "img:1", fs });
  const status = r.gitCalls.find((c) => c.args[0] === "status");
  assert.deepEqual(status.args, ["status", "--porcelain", "--untracked-files=no"]);
  assert.ok(!r.gitCalls.some((c) => c.args[0] === "stash"));
});

test("tracked changes are stashed once and the dirty check ignores untracked files", () => {
  const r = rig({ wip: "d".repeat(40) });
  const out = ensureClone({ ...r, tag: "img:1", fs });
  assert.equal(out.carriedWip, true);
  assert.equal(r.gitCalls.filter((c) => c.args[0] === "stash").length, 1);
});

test("no Mac-side git ever runs inside the clone folder", () => {
  const r = rig({ wip: "c".repeat(40) });
  ensureClone({ ...r, tag: "img:1", fs });
  const root = path.join(r.home, "cezar-work");
  for (const c of r.gitCalls) assert.ok(!path.resolve(c.cwd).startsWith(root), `git ran in ${c.cwd}`);
  assert.deepEqual([...new Set(r.gitCalls.map((c) => c.cwd))], [r.repo]);
});

test("a clean tree carries no wip ref", () => {
  const r = rig();
  const out = ensureClone({ ...r, tag: "img:1", fs });
  assert.equal(out.carriedWip, false);
  assert.ok(!r.gitCalls.some((c) => c.args[0] === "update-ref"));
});

test("re-running does not touch work already in the clone", () => {
  const r = rig();
  const first = ensureClone({ ...r, tag: "img:1", fs });
  fs.writeFileSync(path.join(first.dir, "marker"), "agent edit");
  const callsBefore = r.gitCalls.length;
  const second = ensureClone({ ...r, tag: "img:1", fs });
  assert.equal(second.created, false);
  assert.equal(r.dockerCalls.length, 1);
  assert.equal(r.gitCalls.length, callsBefore);
  assert.equal(fs.readFileSync(path.join(first.dir, "marker"), "utf8"), "agent edit");
});

test("the bundle dir is removed even when the seed fails", () => {
  const r = rig();
  const tmp = path.join(r.home, "bundle-tmp");
  fs.mkdirSync(tmp);
  try {
    assert.throws(() => ensureClone({ ...r, tmp, tag: "t", fs, docker: () => { throw new Error("boom"); } }), /boom/);
    assert.deepEqual(fs.readdirSync(tmp), []);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("a seed that fails after the clone leaves no clone behind, so the next start seeds again", () => {
  const r = rig();
  const seed = (args) => { r.docker(args); throw new Error("the seed container did not finish cloning the bundle into the work tree"); };
  assert.throws(() => ensureClone({ ...r, tag: "img:1", fs, docker: seed }), /the seed container did not finish cloning/);
  const dir = path.join(r.home, "cezar-work", "app");
  assert.ok(!fs.existsSync(path.join(dir, "clone")));
  const again = ensureClone({ ...r, tag: "img:1", fs });
  assert.equal(again.created, true);
  assert.equal(again.dir, path.join(dir, "clone"));
  assert.ok(fs.existsSync(path.join(again.dir, ".git")));
  assert.equal(r.dockerCalls.length, 2);
});

test("a cleanup that fails does not replace the seed's own error", () => {
  const r = rig();
  const clone = path.join(r.home, "cezar-work", "app", "clone");
  const stuck = { ...fs, rmSync: (p, opts) => { if (p === clone) throw new Error("eperm"); return fs.rmSync(p, opts); } };
  const seed = (args) => { r.docker(args); throw new Error("the seed container did not finish cloning the bundle into the work tree"); };
  assert.throws(() => ensureClone({ ...r, tag: "img:1", fs: stuck, docker: seed }), /the seed container did not finish cloning the bundle into the work tree; the partial clone could not be removed: eperm/);
});

test("unusable repo names are refused and the seed container has no network or extra mounts", () => {
  assert.throws(() => cloneDir({ home: "/h", repo: "/" }), /not usable/);
  const args = seedArgs({ tag: "t", bundleDir: "/b", workDir: "/w" });
  const vs = args.flatMap((a, i) => (args[i - 1] === "-v" ? [a] : []));
  assert.deepEqual(vs, ["/b:/seed:ro", "/w:/work:rw"]);
});

const envOf = (args, name) => args.flatMap((a, i) => (args[i - 1] === "-e" && a.startsWith(`${name}=`) ? [a.slice(name.length + 1)] : []))[0];

test("the seed hands the host's origin to the container, so the clone's origin is the forge and not the deleted bundle", () => {
  const r = rig({ origin: "https://github.com/o/app.git" });
  ensureClone({ ...r, tag: "img:1", fs });
  assert.deepEqual(r.gitCalls.find((c) => c.args[0] === "remote").args, ["remote", "get-url", "origin"]);
  assert.equal(envOf(r.dockerCalls[0], "VITO_SEED_ORIGIN"), "https://github.com/o/app.git");
});

test("credentials in the host's origin URL never reach the clone", () => {
  const r = rig({ origin: "https://user:tok@github.com/o/app.git" });
  ensureClone({ ...r, tag: "img:1", fs });
  assert.equal(envOf(r.dockerCalls[0], "VITO_SEED_ORIGIN"), "https://github.com/o/app.git");
});

test("a host repo without origin seeds a clone without origin", () => {
  const r = rig();
  ensureClone({ ...r, tag: "img:1", fs });
  assert.equal(envOf(r.dockerCalls[0], "VITO_SEED_ORIGIN"), "");
});

test("the seed script repoints origin at the handed URL, or removes the bundle origin when none was handed", () => {
  const script = seedArgs({ tag: "t", bundleDir: "/b", workDir: "/w", origin: "git@github.com:o/app.git" }).at(-1);
  assert.match(script, /remote set-url origin "\$VITO_SEED_ORIGIN"/);
  assert.match(script, /remote remove origin/);
});
