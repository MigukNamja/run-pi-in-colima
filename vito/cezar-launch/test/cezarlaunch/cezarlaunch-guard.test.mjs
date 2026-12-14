import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { LOCK_GRACE_MS, acquireStartLock, ensureImage, ensureProxyImage, imageLabel, lockDir, requireCleanFork, sweepWorkDirs } from "../../src/cezarlaunch/cezarlaunch-guard.mjs";
import { proxyBuildArgs, proxySourcesDigest } from "../../src/cezarlaunch/cezarlaunch-inputs.mjs";

const SHA = "e".repeat(40);
const TAG = `vito-cezar:${SHA.slice(0, 12)}`;

function memoryFs() {
  const dirs = new Set();
  const files = new Map();
  const mtimes = new Map();
  const fs = {
    dirs, files, mtimes,
    existsSync: (p) => dirs.has(p) || files.has(p),
    mkdirSync: (p, opts = {}) => {
      if (opts.recursive) {
        const parts = p.split("/").filter(Boolean);
        for (let i = 1; i <= parts.length; i++) dirs.add(`/${parts.slice(0, i).join("/")}`);
        return;
      }
      if (dirs.has(p) || files.has(p)) throw Object.assign(new Error(`EEXIST: ${p}`), { code: "EEXIST" });
      dirs.add(p);
      mtimes.set(p, 0);
    },
    statSync: (p) => (mtimes.has(p) ? { mtimeMs: mtimes.get(p) } : undefined),
    writeFileSync: (p, text) => { dirs.add(dirname(p)); files.set(p, text); },
    readFileSync: (p) => { if (!files.has(p)) throw new Error(`ENOENT: ${p}`); return files.get(p); },
    rmSync: (p) => { dirs.delete(p); files.delete(p); },
  };
  return fs;
}

function fakeLog() {
  const lines = [];
  return { lines, log: (m) => lines.push(m) };
}

test("a second start refuses while the holder process is alive, and a dead holder is taken over", () => {
  const fs = memoryFs();
  const release = acquireStartLock({ home: "/h", fs, pid: 100, alive: () => true });
  assert.ok(fs.dirs.has(lockDir({ home: "/h" })));
  assert.throws(() => acquireStartLock({ home: "/h", fs, pid: 200, alive: () => true }), /another vito start is running \(pid 100\)/);
  assert.equal(fs.readFileSync(`${lockDir({ home: "/h" })}/pid`, "utf8").trim(), "100");
  const { lines, log } = fakeLog();
  const stale = acquireStartLock({ home: "/h", fs, pid: 200, alive: () => false, log });
  assert.match(lines[0], /holder pid 100 is gone/);
  assert.equal(fs.readFileSync(`${lockDir({ home: "/h" })}/pid`, "utf8").trim(), "200");
  stale();
  assert.ok(!fs.dirs.has(lockDir({ home: "/h" })));
  release();
  assert.ok(!fs.dirs.has(lockDir({ home: "/h" })));
});

test("a start killed between the lock's mkdir and its pid file refuses a second start until the grace passes", () => {
  const fs = memoryFs();
  const halfTaken = () => fs.mkdirSync(lockDir({ home: "/h" }));
  halfTaken();
  assert.throws(() => acquireStartLock({ home: "/h", fs, pid: 200, alive: () => false, now: 1000 }), /has no holder pid and is only 1s old/);
  assert.ok(fs.dirs.has(lockDir({ home: "/h" })), "a refused second start leaves the half lock in place");
  const { lines, log } = fakeLog();
  const taken = acquireStartLock({ home: "/h", fs, pid: 200, alive: () => false, log, now: LOCK_GRACE_MS });
  assert.match(lines[0], /holder pid unknown is gone/);
  assert.equal(fs.readFileSync(`${lockDir({ home: "/h" })}/pid`, "utf8").trim(), "200");
  taken();
});

test("a release runs even when the launch throws", () => {
  const fs = memoryFs();
  const release = acquireStartLock({ home: "/h", fs, pid: 1, alive: () => true });
  const guardedLaunch = () => {
    try { throw new Error("boom"); } finally { release(); }
  };
  assert.throws(guardedLaunch, /boom/);
  assert.ok(!fs.dirs.has(lockDir({ home: "/h" })));
});

test("the sweep removes only seed and take leftovers under the repo's work dir", () => {
  const fs = {
    existsSync: (p) => p === "/h/cezar-work/proj",
    readdirSync: () => ["clone", ".seed-dead", ".take-dead", "notes"],
    rmSync: (p) => { fs.removed.push(p); },
    removed: [],
  };
  const { lines, log } = fakeLog();
  const swept = sweepWorkDirs({ home: "/h", repo: "/Users/m/proj", fs, log });
  assert.deepEqual(swept, [".seed-dead", ".take-dead"]);
  assert.deepEqual(fs.removed, ["/h/cezar-work/proj/.seed-dead", "/h/cezar-work/proj/.take-dead"]);
  assert.match(lines[0], /swept 2 stale work dir/);
});

test("a dirty fork tree is refused before any image is inspected", () => {
  const calls = [];
  assert.throws(() => requireCleanFork({ tree: "/t", git: (args) => { calls.push(args); return " M src/x.mjs\n"; } }), /refusing a dirty fork tree \/t/);
  assert.deepEqual(calls, [["-C", "/t", "status", "--porcelain"]]);
  assert.equal(requireCleanFork({ tree: "/t", git: () => "" }), "/t");
});

const SRC = "5".repeat(16);
const OLD_SRC = "4".repeat(16);

function labelDocker({ shift: current }) {
  return (args) => {
    const state = current();
    if (state === undefined) throw new Error("no such image");
    return `${args.find((a) => a.startsWith("{{index")).includes("sources") ? state[1] : state[0]}\n`;
  };
}

test("an image whose labels are the fork sha and these sources is used without building", () => {
  const built = [];
  const { lines, log } = fakeLog();
  const docker = labelDocker({ shift: () => [SHA, SRC] });
  const tag = ensureImage({ docker, sha: SHA, sources: SRC, tree: "/t", build: (d) => built.push(d), log });
  assert.equal(tag, TAG);
  assert.deepEqual(built, []);
  assert.deepEqual(lines, [`cockpit image ${TAG}: sha ${SHA}`]);
});

test("a missing or behind image is built and both shas are printed", () => {
  const cases = [
    { before: undefined, line: `sha absent -> ${SHA}` },
    { before: ["c".repeat(40), SRC], line: `sha ${"c".repeat(40)} -> ${SHA}` },
  ];
  for (const { before, line } of cases) {
    const built = [];
    const { lines, log } = fakeLog();
    let state = before;
    const docker = labelDocker({ shift: () => state });
    const build = (d) => { built.push(d); state = [SHA, SRC]; };
    assert.equal(ensureImage({ docker, sha: SHA, sources: SRC, tree: "/t", build, log }), TAG);
    assert.deepEqual(built, [{ tree: "/t", sha: SHA, tag: TAG }]);
    assert.deepEqual(lines, [`cockpit image ${TAG}: ${line}; building`, `cockpit image ${TAG}: sha ${SHA}`]);
  }
});

test("an image with the right sha but other cezar-image sources is rebuilt by the launcher", () => {
  const built = [];
  const { lines, log } = fakeLog();
  let state = [SHA, OLD_SRC];
  const docker = labelDocker({ shift: () => state });
  const build = (d) => { built.push(d); state = [SHA, SRC]; };
  assert.equal(ensureImage({ docker, sha: SHA, sources: SRC, tree: "/t", build, log }), TAG);
  assert.deepEqual(built, [{ tree: "/t", sha: SHA, tag: TAG }]);
  assert.deepEqual(lines, [`cockpit image ${TAG}: sources ${OLD_SRC} -> ${SRC}; building`, `cockpit image ${TAG}: sha ${SHA}`]);
});

test("a rebuild that leaves the old sources label is refused naming both", () => {
  const docker = labelDocker({ shift: () => [SHA, OLD_SRC] });
  assert.throws(() => ensureImage({ docker, sha: SHA, sources: SRC, tree: "/t", build: () => {} }), new RegExp(`sources label "${OLD_SRC}", not ${SRC}`));
});

test("a build that leaves the wrong label is refused", () => {
  let state;
  const docker = labelDocker({ shift: () => state });
  assert.throws(() => ensureImage({ docker, sha: SHA, sources: SRC, tree: "/t", build: () => { state = ["f".repeat(40), SRC]; } }), /sha label/);
});

test("a build that fails names the build, not a missing image", () => {
  assert.throws(() => ensureImage({ docker: () => { throw new Error("no"); }, sha: SHA, sources: SRC, tree: "/t", build: () => { throw new Error("make failed"); } }), /cockpit image build failed: make failed/);
});

const D1 = "aaaa";
const D2 = "bbbb";

test("a proxy image whose sources label matches is left alone", () => {
  const docker = (args) => (args.join(" ").includes("sources") ? `${D1}\n` : "x");
  assert.equal(ensureProxyImage({ docker, sources: D1, dockerAt: () => { throw new Error("must not build"); } }), "vito-proxy");
});

test("an absent, unlabelled or stale proxy image is rebuilt with the digest as a label, logging both digests", () => {
  for (const [before, shown] of [[null, "absent"], ["", "unlabelled"], [D1, D1]]) {
    const built = [];
    const { lines, log } = fakeLog();
    let label = before;
    const docker = () => { if (label === null) throw new Error("docker image inspect vito-proxy found no local image, so the proxy image is absent"); return `${label}\n`; };
    ensureProxyImage({ docker, sources: D2, dockerAt: (args) => { built.push(args); label = D2; }, log });
    assert.deepEqual(built, [proxyBuildArgs(D2)]);
    assert.ok(built[0].includes(`runpi.vito-proxy.sources=${D2}`));
    assert.match(lines[0], new RegExp(`sources ${shown} -> ${D2}; building`));
  }
});

test("a failed proxy build or a wrong label after it is refused with the build command", () => {
  const stale = () => `${D1}\n`;
  assert.throws(() => ensureProxyImage({ docker: stale, sources: D2, dockerAt: () => { throw new Error("boom"); } }), /build failed: boom[\s\S]*docker build -t vito-proxy --label/);
  assert.throws(() => ensureProxyImage({ docker: stale, sources: D2, dockerAt: () => {} }), /sources label "aaaa", not bbbb[\s\S]*docker build -t vito-proxy/);
  const gone = () => { throw new Error("docker image inspect vito-proxy found no local image, so the proxy image is absent"); };
  assert.throws(() => ensureProxyImage({ docker: gone, sources: D2, dockerAt: () => {} }), /sources label ""[\s\S]*docker build/);
});

test("the proxy digest follows the src tree and the Dockerfile", () => {
  const root = mkdtempSync(join(tmpdir(), "px-"));
  mkdirSync(join(root, "src/a"), { recursive: true });
  mkdirSync(join(root, "image"));
  writeFileSync(join(root, "image/Dockerfile"), "F");
  writeFileSync(join(root, "src/a/x.mjs"), "1");
  const d = proxySourcesDigest({ root });
  assert.equal(proxySourcesDigest({ root }), d);
  writeFileSync(join(root, "src/a/x.mjs"), "2");
  assert.notEqual(proxySourcesDigest({ root }), d);
  assert.match(proxySourcesDigest(), /^[0-9a-f]{16}$/);
});

test("imageLabel reads the sha label and treats a missing image as absent", () => {
  assert.equal(imageLabel({ docker: () => `${SHA}\n`, tag: TAG }), SHA);
  assert.equal(imageLabel({ docker: () => { throw new Error("no"); }, tag: TAG }), "");
});
