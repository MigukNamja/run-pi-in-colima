/**
 * Seam: afk-run/src/humanonlymounts.mjs — the read-only lock the AFK sandbox
 * mounts over the human-only image path set (#698).
 *
 * The mount set is derived from `.github/scripts/human-only-paths.json` and
 * nothing else, so a widened list locks a new path with no second edit; the
 * surface covers the whole declared area — an existing file, a new file inside
 * a fully declared directory, a delete, and either end of a rename — because a
 * mount that only pins file bytes leaves the directory writable.
 *
 * The mount list and the provider wrapper are pinned beside this file, in
 * humanonlymounts-wiring.test.mjs; the transcript-classification arm lives in
 * humanonlymounts-denial.test.mjs.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { declaredHumanOnlyPaths, humanOnlySurface, SET_REL } from "../../src/humanonlymounts.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");

function gitIn(dir) {
  return (...args) => {
    const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
    return r.stdout.trim();
  };
}

function fixtureRepo({ declared, files = [], dirs = [] }) {
  const dir = mkdtempSync(join(tmpdir(), "humanonly-"));
  const git = gitIn(dir);
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@t");
  git("config", "user.name", "t");
  writeFileSync(join(dir, "base.txt"), "base\n");
  for (const d of dirs) mkdirSync(join(dir, d), { recursive: true });
  for (const f of files) {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    writeFileSync(join(dir, f), "#!/bin/sh\n");
  }
  if (declared) {
    const setPath = join(dir, SET_REL);
    mkdirSync(dirname(setPath), { recursive: true });
    writeFileSync(setPath, `${JSON.stringify({ ruling: "fixture ruling", note: "fixture", paths: declared.map((path) => ({ path, reason: "fixture" })) }, null, 2)}\n`);
  }
  git("add", "-A", "-f");
  git("commit", "-q", "-m", "fixture");
  return { dir, git, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function expand(surface, tree) {
  const git = gitIn(tree);
  return [...surface.files, ...surface.dirs.flatMap((d) => git("ls-files", "-z", "--", d).split("\0").filter(Boolean))].sort();
}

const declaration = JSON.parse(readFileSync(join(ROOT, SET_REL), "utf8"));
const DECLARED = declaration.paths.map((p) => p.path).sort();

test("#698: the declared set is read from the one file — every entry, nothing else", () => {
  assert.deepEqual(declaredHumanOnlyPaths(ROOT).sort(), DECLARED);
  for (const p of DECLARED) {
    assert.equal(gitIn(ROOT)("ls-files", "--", p).split("\n").filter(Boolean).length, 1, `${p} must be a tracked file`);
  }
});

test("#698: the surface covers every declared path exactly once — the mounts cannot drift from the set", () => {
  const surface = humanOnlySurface(ROOT);
  const covered = expand(surface, ROOT);
  assert.deepEqual([...covered].sort(), DECLARED, "a declared path the surface does not lock would stay writable in the sandbox");
  assert.deepEqual([...surface.files, ...surface.dirs].sort().filter((p) => DECLARED.includes(p)), surface.files, "a directory lock owns its members; no member is also a file mount");
  assert.ok(surface.dirs.includes("bin/lib/image/imagebuildlib"), "a directory whose entire tracked content is declared is locked as a directory, so a NEW file inside it is no longer writable");
});

test("#698: a fully declared directory is one directory mount; an undeclared tracked sibling decomposes it back to file mounts", () => {
  const repo = fixtureRepo({
    declared: ["lib/one.sh", "lib/two.sh", "other/three.sh"],
    files: ["lib/one.sh", "lib/two.sh", "other/three.sh", "other/keep.sh"],
    dirs: ["lib", "other"],
  });
  try {
    let surface = humanOnlySurface(repo.dir);
    assert.deepEqual(surface.dirs, ["lib"], "lib/ holds only declared files, so it is locked whole");
    assert.deepEqual(surface.files, ["other/three.sh"], "other/ also holds an undeclared file, so it stays a per-file lock");
    assert.deepEqual(expand(surface, repo.dir), ["lib/one.sh", "lib/two.sh", "other/three.sh"], "the locks cover the declared paths and nothing else");

    writeFileSync(join(repo.dir, "lib", "three.sh"), "#!/bin/sh\n");
    surface = humanOnlySurface(repo.dir);
    assert.deepEqual(surface.dirs, ["lib"], "an untracked new file is exactly what the directory lock is for — it must not decompose");

    repo.git("add", "-f", "lib/three.sh");
    repo.git("commit", "-q", "-m", "an undeclared tracked module arrives");
    surface = humanOnlySurface(repo.dir);
    assert.deepEqual(surface.dirs, [], "an undeclared tracked module makes the directory no longer fully declared — never a silent policy widening");
    assert.deepEqual(surface.files, ["lib/one.sh", "lib/two.sh", "other/three.sh"]);

    writeFileSync(join(repo.dir, SET_REL), `${JSON.stringify({ paths: [{ path: "lib/one.sh" }, { path: "lib/two.sh" }, { path: "lib/three.sh" }, { path: "other/three.sh" }] }, null, 2)}\n`);
    surface = humanOnlySurface(repo.dir);
    assert.deepEqual(surface.dirs, ["lib"], "a widened set locks the new member with no second edit");
  } finally {
    repo.cleanup();
  }
});

test("#698: the surface fails closed — no set, unreadable set, empty set, a non-string path", () => {
  const missing = fixtureRepo({ files: ["a.sh"] });
  try {
    assert.throws(() => declaredHumanOnlyPaths(missing.dir), /human-only-paths\.json/);
  } finally {
    missing.cleanup();
  }
  const empty = fixtureRepo({ declared: [], files: ["a.sh"] });
  try {
    writeFileSync(join(empty.dir, SET_REL), '{"paths":[]}\n');
    assert.throws(() => humanOnlySurface(empty.dir), /empty|paths/);
    writeFileSync(join(empty.dir, SET_REL), '{"paths":[{"reason":"no path"}]}\n');
    assert.throws(() => humanOnlySurface(empty.dir), /path/);
    writeFileSync(join(empty.dir, SET_REL), "not json\n");
    assert.throws(() => humanOnlySurface(empty.dir), /human-only-paths\.json/);
  } finally {
    empty.cleanup();
  }
});
