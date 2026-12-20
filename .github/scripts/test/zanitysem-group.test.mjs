/**
 * Seam: the part of .github/scripts/zanitysem.mjs that owns the pass's process group once the pass
 * runs detached. A bound that fires kills the group, and so must a committer who interrupts or walks
 * away mid-pass, because nothing else reaps a pass the run never finished.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnJoined } from "../suite-spawn.mjs";
import { reapGroup } from "../zanitysem.mjs";

const SCRIPT = join(import.meta.dirname, "..", "zanitysem.mjs");
const AWAITCOND = join(import.meta.dirname, "..", "..", "..", "harness", "lib", "awaitcond.mjs");
const ON = '[semantic]\nurl = "http://127.0.0.1:8080"\n';

function scene() {
  const root = mkdtempSync(join(tmpdir(), "zanitysem-group-"));
  const dir = join(root, "repo");
  mkdirSync(dir);
  const snap = join(root, "snap");
  mkdirSync(snap);
  writeFileSync(join(snap, "zanity.toml"), ON);
  writeFileSync(join(snap, "a.mjs"), "export const a = 1;\n");
  return { root, dir, snap };
}

const held = async (fn) => {
  const tree = scene();
  try {
    await fn(tree);
  } finally {
    rmSync(tree.root, { recursive: true, force: true });
  }
};

const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const namedBy = async (file) => {
  const end = Date.now() + 20000;
  while (!existsSync(file) && Date.now() < end) await pause(10);
  return existsSync(file);
};
const descendant = async (file) => {
  const named = await namedBy(file);
  assert.ok(named, `the stub never named its descendant at ${file}, so nothing below proves anything about it`);
  const pid = Number(readFileSync(file, "utf8").trim());
  assert.ok(Number.isInteger(pid) && pid > 0, `the stub named ${JSON.stringify(readFileSync(file, "utf8"))} as its descendant, which is no pid`);
  const end = Date.now() + 10000;
  while (Date.now() < end) {
    try {
      process.kill(pid, 0);
    } catch {
      return;
    }
    await pause(20);
  }
  try {
    process.kill(pid, "SIGKILL");
  } catch (e) {
    assert.equal(e.code, "ESRCH", `the leftover descendant ${pid} refused SIGKILL: ${e.message}`);
  }
  assert.fail(`the stub's descendant ${pid} outlived the run; the bound signals the binary alone, so a process it started is orphaned, reparented and still running — the suite supervisor reads that as a leak and fails a run where every test passed`);
};

const sleepy = (tree, file) => {
  const bin = join(tree.dir, "sleepy");
  writeFileSync(bin, `#!/usr/bin/env bash\nsleep 30 & kid=$!\necho "$kid" > "${file}"\nwait\n`);
  chmodSync(bin, 0o755);
  return bin;
};

const harness = (tree, body) => {
  const file = join(tree.root, "harness.mjs");
  writeFileSync(file, `import { existsSync, readFileSync } from "node:fs";\nimport { awaitCond } from "${AWAITCOND}";\nimport { reapGroup, semanticRun } from "${SCRIPT}";\n${body}\n`);
  return file;
};

const call = (tree, bin) => `semanticRun({ zanity: ${JSON.stringify(bin)}, snapshot: ${JSON.stringify(tree.snap)}, store: ${JSON.stringify(join(tree.root, "store.db"))}, files: ["a.mjs"], secs: 30 })`;

const wait = (file) => `await awaitCond("the stub to name its descendant", () => existsSync(${JSON.stringify(file)}), { budgetMs: 20000 });`;

test("a Ctrl-C mid-pass takes the whole run with it, because the pass runs in a group of its own", () =>
  held(async (tree) => {
    const file = join(tree.root, "sleepy.pid");
    const bin = sleepy(tree, file);
    const run = harness(tree, `const run = ${call(tree, bin)}\n${wait(file)}\nprocess.kill(process.pid, "SIGINT");\nawait run;`);
    const r = await spawnJoined(process.execPath, [run], { cwd: tree.dir, encoding: "utf8" });
    assert.equal(r.signal, "SIGINT", `the interrupt must end the pass and reach the committer as the signal it was, not be swallowed: ${r.stdout}${r.stderr}`);
    await descendant(file);
  }));

test("a committer that walks away mid-pass takes the pass's group with it, because no one else reaps a pass the run never finished", () =>
  held(async (tree) => {
    const file = join(tree.root, "sleepy.pid");
    const bin = sleepy(tree, file);
    const run = harness(tree, `const run = ${call(tree, bin)};\n${wait(file)}\nprocess.exit(0);`);
    const r = await spawnJoined(process.execPath, [run], { cwd: tree.dir, encoding: "utf8" });
    assert.equal(r.code, 0, `walking away is the committer's own exit, and it must not leave the pass behind: ${r.stdout}${r.stderr}`);
    await descendant(file);
  }));

test("a pass that already ended reaps as already-gone, not as a pass still running past the commit", () =>
  held(async (tree) => {
    const file = join(tree.root, "ended.pid");
    const bin = join(tree.dir, "ended");
    writeFileSync(bin, `#!/usr/bin/env bash\necho "$$" > "${file}"\nexit 0\n`);
    chmodSync(bin, 0o755);
    const run = harness(tree, `await ${call(tree, bin)};\nconsole.log(reapGroup({ pid: Number(readFileSync(${JSON.stringify(file)}, "utf8").trim()) }));`);
    const r = await spawnJoined(process.execPath, [run], { cwd: tree.dir, encoding: "utf8" });
    assert.equal(r.stdout.trim().split("\n").at(-1), "already-gone", `the group of a pass that ended on its own is gone, and reaping it again must answer that instead of throwing at the committer: ${r.stdout}${r.stderr}`);
  }));