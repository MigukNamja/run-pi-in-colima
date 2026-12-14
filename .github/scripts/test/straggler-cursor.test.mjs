import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const SCRIPT = join(resolve(import.meta.dirname, "..", "..", ".."), ".github", "scripts", "straggler-close.sh");

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "straggler-cur-"));
  const git = (words) => {
    const r = spawnSync("git", words, { cwd: dir, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  git(["init", "-q", "-b", "main"]);
  git(["config", "user.email", "t@example.com"]);
  git(["config", "user.name", "t"]);
  git(["commit", "-q", "--allow-empty", "-m", "seed"]);
  writeFileSync(join(dir, "gh"), `#!/usr/bin/env node
const fs = require("fs");
const a = process.argv.slice(2);
fs.appendFileSync(process.env.REC, JSON.stringify(a) + "\\n");
if (a[0] === "issue" && a[1] === "view") process.stdout.write("OPEN \\n");
else if (a[0] === "issue" && a[1] === "close") process.exit(0);
else { process.stderr.write("unexpected\\n"); process.exit(2); }
`, { mode: 0o755 });
  const run = (words) => spawnSync("bash", [SCRIPT, ...words], { cwd: dir, encoding: "utf8", env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, REC: join(dir, "rec") } });
  const closes = () => (existsSync(join(dir, "rec")) ? readFileSync(join(dir, "rec"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((c) => c[1] === "close").map((c) => c[2]) : []);
  return { dir, git, run, closes };
}

test("#1198 straggler: a cursor range reaches past 200 commits, closes, and advances the cursor", () => {
  const { dir, git, run, closes } = repo();
  try {
    const cursor = join(dir, "cursor");
    writeFileSync(cursor, `${git(["rev-parse", "HEAD"])}\n`);
    git(["commit", "-q", "--allow-empty", "-m", "#7: oldest work"]);
    for (let i = 0; i < 210; i++) git(["commit", "-q", "--allow-empty", "-m", `chore: filler ${i}`]);
    const r = run(["--cursor", cursor]);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(closes(), ["7"]);
    assert.equal(readFileSync(cursor, "utf8").trim(), git(["rev-parse", "HEAD"]));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("#1198 straggler: --dry-run lists, closes nothing and leaves the cursor", () => {
  const { dir, git, run, closes } = repo();
  try {
    const cursor = join(dir, "cursor");
    const start = git(["rev-parse", "HEAD"]);
    writeFileSync(cursor, `${start}\n`);
    git(["commit", "-q", "--allow-empty", "-m", "#8: work"]);
    const r = run(["--cursor", cursor, "--dry-run"]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /would close #8/);
    assert.deepEqual(closes(), []);
    assert.equal(readFileSync(cursor, "utf8").trim(), start);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("#1198 straggler: --since backfills with no cursor, and a missing cursor without --since refuses", () => {
  const { dir, git, run, closes } = repo();
  try {
    git(["commit", "-q", "--allow-empty", "-m", "#9: work"]);
    assert.equal(run(["--cursor", join(dir, "none")]).status, 2);
    const r = run(["--since", "1 day ago", "--dry-run"]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /would close #9/);
    assert.deepEqual(closes(), []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("#1198 straggler: a cursor that is not an ancestor is refused", () => {
  const { dir, git, run } = repo();
  try {
    git(["checkout", "-q", "-b", "side"]);
    git(["commit", "-q", "--allow-empty", "-m", "side"]);
    const side = git(["rev-parse", "HEAD"]);
    git(["checkout", "-q", "main"]);
    writeFileSync(join(dir, "cursor"), `${side}\n`);
    assert.equal(run(["--cursor", join(dir, "cursor")]).status, 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
