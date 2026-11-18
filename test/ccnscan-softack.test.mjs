/**
 * Seam: bin/lib/ccnscan.py --soft (#836) — a `Soft-limit: <path>: <reason>`
 * commit trailer acknowledges a path's soft warnings; exit stays 0.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const SCAN = resolve(import.meta.dirname, "..", "bin", "lib", "ccnscan.py");

function git(cwd, ...argv) {
  const r = spawnSync("git", argv, { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, `git ${argv.join(" ")}: ${r.stderr}`);
}

const put = (dir, rel, text) => {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), text);
};
const lines = (n) => Array.from({ length: n }, (_, i) => `const v${i} = ${i};`).join("\n") + "\n";
const fn = (n) => `function big() {\n${Array.from({ length: n - 2 }, (_, i) => `  void ${i};`).join("\n")}\n}\n`;

function run(files, message, uncommitted = false) {
  const dir = mkdtempSync(join(tmpdir(), "ccnscan-ack-"));
  try {
    git(dir, "init", "-q", "-b", "main");
    git(dir, "config", "user.email", "t@example.com");
    git(dir, "config", "user.name", "t");
    git(dir, "config", "commit.gpgsign", "false");
    put(dir, "keep.txt", "x\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "base");
    git(dir, "checkout", "-q", "-b", "work");
    for (const [rel, text] of Object.entries(files)) put(dir, rel, text);
    if (!uncommitted) {
      git(dir, "add", "-A");
      git(dir, "commit", "-q", "-m", message);
    }
    const env = { ...process.env };
    delete env.VERIFY_BASE;
    const r = spawnSync("python3", [SCAN, dir, "--soft", "--base", "main"], { encoding: "utf8", env });
    return { status: r.status, lines: r.stdout.trimEnd().split("\n") };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a matching trailer acknowledges; without it the warning is unacknowledged", () => {
  const ok = run({ "a.mjs": lines(250) }, "new\n\nSoft-limit: a.mjs: generated table");
  assert.equal(ok.status, 0);
  assert.equal(ok.lines[0], "soft-limit a.mjs lines=250 soft=200 acknowledged: generated table");
  assert.equal(ok.lines.at(-1), "soft-limit: 0 unacknowledged, 1 acknowledged");
  const no = run({ "a.mjs": lines(250) }, "new");
  assert.equal(no.status, 0);
  assert.equal(no.lines[0], "soft-limit a.mjs lines=250 soft=200");
  assert.equal(no.lines.at(-1), "soft-limit: 1 unacknowledged, 0 acknowledged");
});

test("an empty reason or another path does not acknowledge", () => {
  const empty = run({ "a.mjs": lines(250) }, "new\n\nSoft-limit: a.mjs: ");
  assert.equal(empty.lines.at(-1), "soft-limit: 1 unacknowledged, 0 acknowledged");
  const other = run({ "a.mjs": lines(250) }, "new\n\nSoft-limit: b.mjs: nope");
  assert.equal(other.lines.at(-1), "soft-limit: 1 unacknowledged, 0 acknowledged");
});

test("a path containing ' - ' still parses", () => {
  const r = run({ "dir/a - b.mjs": lines(250) }, "new\n\nSoft-limit: dir/a - b.mjs: big - on purpose");
  assert.equal(r.lines[0], "soft-limit dir/a - b.mjs lines=250 soft=200 acknowledged: big - on purpose");
});

test("a file trailer acknowledges the function warnings too", () => {
  const r = run({ "f.mjs": fn(60) + lines(200) }, "new\n\nSoft-limit: f.mjs: reason");
  assert.equal(r.lines.filter((l) => l.endsWith("acknowledged: reason")).length, 2);
  assert.equal(r.lines.at(-1), "soft-limit: 0 unacknowledged, 2 acknowledged");
});

test("an uncommitted file stays unacknowledged", () => {
  const r = run({ "a.mjs": lines(250) }, "", true);
  assert.equal(r.lines.at(-1), "soft-limit: 1 unacknowledged, 0 acknowledged");
});
