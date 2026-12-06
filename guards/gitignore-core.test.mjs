import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

/**
 * Seam: #1398 — the sandbox core_pattern is the bare name `core` with
 * unlimited size, so a crash drops a full memory image into the worktree and
 * cezar's autosave (`git add -A`) committed it. These pins run the repo's
 * REAL .gitignore in throwaway repos: dump-shaped paths at any depth must be
 * ignored, the `!core/` negation must keep a source directory named `core`
 * fully proposed (the slashless convention's known trap), and no tracked path
 * may collide with the new patterns. Git invocations run with global/system
 * config neutralized, as in gitignore-symlink.test.mjs.
 */
const ROOT = resolve(import.meta.dirname, "..");

const DUMPS = ["core", "core.12345", "sub/core"];
const SOURCES = ["src/core/index.mjs", "core/inner/a.mjs", "sub/core/keep.mjs"];

function git(args, cwd) {
  return spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_SYSTEM: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
    },
  });
}

function materialize() {
  const dir = mkdtempSync(join(tmpdir(), "gitignore-core-"));
  git(["init", "-q"], dir);
  writeFileSync(join(dir, ".gitignore"), readFileSync(join(ROOT, ".gitignore")));
  return dir;
}

function write(dir, rel) {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), "x\n");
  return rel;
}

function cleanup(dir) {
  return () => rmSync(dir, { recursive: true, force: true });
}

function proposed(add) {
  return new Set(
    add.stdout
      .split("\n")
      .map((l) => (l.startsWith("add '") ? l.slice(5, -1) : null))
      .filter(Boolean),
  );
}

test("#1398: dump-shaped core paths are ignored at any depth, and add -A never proposes them", () => {
  const dir = materialize();
  try {
    for (const dump of DUMPS) write(dir, dump);
    write(dir, "visible.txt");
    const probe = git(["check-ignore", "-v", ...DUMPS], dir);
    assert.equal(probe.status, 0, `check-ignore must match every dump path: ${probe.stderr}`);
    const matched = new Set(
      probe.stdout
        .trimEnd()
        .split("\n")
        .filter(Boolean)
        .map((l) => l.slice(l.indexOf("\t") + 1)),
    );
    for (const dump of DUMPS) {
      assert.ok(matched.has(dump), `the dump path ${dump} must match an ignore pattern`);
    }
    const add = git(["add", "-A", "--dry-run"], dir);
    assert.equal(add.status, 0);
    const seen = proposed(add);
    for (const dump of DUMPS) {
      assert.ok(!seen.has(dump), `add -A must not propose the dump ${dump}: ${add.stdout}`);
    }
    assert.ok(seen.has("visible.txt"), `control: the machinery must still propose ordinary files: ${add.stdout}`);
  } finally {
    cleanup(dir)();
  }
});

test("#1398: a source directory named core stays fully visible (the !core/ negation)", () => {
  const dir = materialize();
  try {
    const sources = SOURCES.map((p) => write(dir, p));
    const probe = git(["check-ignore", ...SOURCES], dir);
    assert.equal(probe.status, 1, `no source path under a core/ directory may be ignored: ${probe.stdout}`);
    const add = git(["add", "-A", "--dry-run"], dir);
    assert.equal(add.status, 0);
    const seen = proposed(add);
    for (const source of sources) {
      assert.ok(seen.has(source), `add -A must propose ${source}: ${add.stdout}`);
    }
  } finally {
    cleanup(dir)();
  }
});

test("#1398: no tracked path collides with the new patterns", () => {
  const ls = git(["ls-files"], ROOT);
  assert.equal(ls.status, 0, `git ls-files must run: ${ls.stderr}`);
  for (const path of ls.stdout.split("\n").filter(Boolean)) {
    for (const component of path.split("/")) {
      assert.notEqual(component, "core", `tracked path ${path} has a core component the ignore would swallow`);
      assert.ok(!/^core\.\d/.test(component), `tracked path ${path} has a core.N component the ignore would swallow`);
    }
  }
});
