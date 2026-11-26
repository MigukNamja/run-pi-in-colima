import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { acquireStartLock, ensureImage, ensureProxyImage, imageLabel, lockDir, requireCleanFork, sweepWorkDirs } from "../../src/cezarlaunch/cezarlaunch-guard.mjs";
import { proxyBuildArgs, proxySourcesDigest } from "../../src/cezarlaunch/cezarlaunch-inputs.mjs";

const SHA = "e".repeat(40);
const TAG = `vito-cezar:${SHA.slice(0, 12)}`;

function memoryFs() {
  const dirs = new Set();
  const files = new Map();
  const fs = {
    dirs, files,
    existsSync: (p) => dirs.has(p) || files.has(p),
    mkdirSync: (p, opts = {}) => {
      if (opts.recursive) {
        const parts = p.split("/").filter(Boolean);
        for (let i = 1; i <= parts.length; i++) dirs.add(`/${parts.slice(0, i).join("/")}`);
        return;
      }
      if (dirs.has(p) || files.has(p)) throw Object.assign(new Error(`EEXIST: ${p}`), { code: "EEXIST" });
      dirs.add(p);
    },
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

test("a release runs even when the launch throws", () => {
  const fs = memoryFs();
  const release = acquireStartLock({ home: "/h", fs, pid: 1, alive: () => true });
  try { throw new Error("boom"); } catch {
    release();
  }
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

test("an image whose label is the fork sha is used without building", () => {
  const built = [];
  const { lines, log } = fakeLog();
  const tag = ensureImage({ docker: () => `${SHA}\n`, sha: SHA, tree: "/t", build: (d) => built.push(d), log });
  assert.equal(tag, TAG);
  assert.deepEqual(built, []);
  assert.deepEqual(lines, [`cockpit image ${TAG}: sha ${SHA}`]);
});

test("a missing or stale image is built and both shas are printed", () => {
  const built = [];
  const { lines, log } = fakeLog();
  let inspections = 0;
  const docker = () => {
    inspections += 1;
    if (inspections === 1) throw new Error("no such image");
    return `${SHA}\n`;
  };
  assert.equal(ensureImage({ docker, sha: SHA, tree: "/t", build: (d) => built.push(d), log }), TAG);
  assert.deepEqual(built, [{ tree: "/t", sha: SHA, tag: TAG }]);
  assert.deepEqual(lines, [
    `cockpit image ${TAG}: sha absent -> ${SHA}; building`,
    `cockpit image ${TAG}: sha ${SHA}`,
  ]);

  const stale = fakeLog();
  let seen = 0;
  const old = "c".repeat(40);
  const docker2 = () => { seen += 1; return seen === 1 ? `${old}\n` : `${SHA}\n`; };
  ensureImage({ docker: docker2, sha: SHA, tree: "/t", build: () => {}, log: stale.log });
  assert.match(stale.lines[0], new RegExp(`sha ${old} -> ${SHA}; building`));
});

test("a build that leaves the wrong label is refused", () => {
  let inspections = 0;
  const docker = () => { inspections += 1; return inspections === 1 ? "" : "f".repeat(40); };
  assert.throws(() => ensureImage({ docker, sha: SHA, tree: "/t", build: () => {} }), /sha label/);
});

test("a build that fails names the build, not a missing image", () => {
  assert.throws(() => ensureImage({ docker: () => { throw new Error("no"); }, sha: SHA, tree: "/t", build: () => { throw new Error("make failed"); } }), /cockpit image build failed: make failed/);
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
    const docker = () => { if (label === null) throw new Error("no"); return `${label}\n`; };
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
  const gone = () => { throw new Error("no"); };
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
