import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { repoFiles, unaccounted } from "../harness/lib/repofiles.mjs";

const ROOT = resolve(import.meta.dirname, "..");

function withRepo(files, body) {
  const dir = mkdtempSync(join(tmpdir(), "repofiles-"));
  try {
    const git = (argv) => execFileSync("git", argv, { cwd: dir, encoding: "utf8" });
    git(["init", "-q", "."]);
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(join(dir, path, ".."), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
    git(["add", "-A"]);
    git(["-c", "user.email=a@b", "-c", "user.name=a", "commit", "-qm", "fixture"]);
    return body(dir, git);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const CENSUS_FILES = {
  ".gitignore": "scratch/\n",
  "src/committed.mjs": "export const a = 1;\n",
};

test("#679 a file that exists only on disk joins the census — the verdict follows content, not git state", () => {
  withRepo(CENSUS_FILES, (dir) => {
    assert.deepEqual(repoFiles(["src/*.mjs"], dir), ["src/committed.mjs"]);
    writeFileSync(join(dir, "src/late.mjs"), "export const b = 2;\n");
    assert.deepEqual(
      repoFiles(["src/*.mjs"], dir),
      ["src/committed.mjs", "src/late.mjs"],
      "an unstaged module must be judged exactly as it will be once committed",
    );
  });
});

test("#679 the ignored scratch tree stays invisible — .gitignore is the exclusion boundary, no hand-kept denylist", () => {
  withRepo(CENSUS_FILES, (dir) => {
    mkdirSync(join(dir, "scratch"), { recursive: true });
    writeFileSync(join(dir, "scratch/probe.mjs"), "export const c = 3;\n");
    assert.deepEqual(repoFiles(["scratch/*.mjs"], dir), []);
    assert.deepEqual(repoFiles([], dir), [".gitignore", "src/committed.mjs"]);
  });
});

test("#679 the census refuses an unstaged module and names the stage command", () => {
  withRepo(CENSUS_FILES, (dir) => {
    writeFileSync(join(dir, "src/late.mjs"), "export const b = 2;\n");
    const map = { "src/committed.mjs": { owner: "fixture" } };
    const missing = repoFiles(["src/*.mjs"], dir).filter((p) => !(p in map));
    assert.deepEqual(missing, ["src/late.mjs"], "a module with no row is unaccounted whether or not it is committed");
    assert.match(
      unaccounted(missing),
      /on disk, not yet in the commit: git add src\/late\.mjs$/,
      "the refusal carries the exact repair — self-healing without mutating the index",
    );
    assert.equal(unaccounted([]), "", "a clean census adds nothing to the message");
  });
});

test("#679 the union keeps every committed file and lists each path once, sorted", () => {
  withRepo(CENSUS_FILES, (dir) => {
    writeFileSync(join(dir, "src/late.mjs"), "export const b = 2;\n");
    const union = repoFiles(["src/*.mjs"], dir);
    assert.equal(new Set(union).size, union.length, "a path present in both arms appears once");
    assert.deepEqual(union, [...union].sort(), "the census is sorted, so a diff of it reads as a set change");
  });
});

test("#679 this repo's own census is a superset of the index — the guard did not lose a committed file", () => {
  const union = repoFiles(["test/*.test.mjs", ".github/scripts/test/*.test.mjs", "afk-run/src/*.mjs"], ROOT);
  for (const known of [".github/scripts/test/testglob.test.mjs", "afk-run/src/diffcov.mjs"]) {
    assert.ok(union.includes(known), `${known} must survive the census`);
  }
});
