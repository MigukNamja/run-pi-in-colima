/**
 * Seam: the afkqueue suite family's git fixture kit. Every test builds a
 * throwaway repo with a main branch and an afk/staging twin, writes outbox
 * notes into it, and collects the queue loop's two streams. The family reaches
 * this kit only through afkqueue-helpers.mjs, the barrel every sibling imports.
 */
import { spawnSync } from "node:child_process";
import { scratchDir } from "../../../harness/lib/tmpsweep.mjs";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { STAGING_BRANCH } from "../../src/afksync.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const BRANCH = STAGING_BRANCH;

function gitRunner(dir) {
  return (args) => {
    const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
    return r.stdout.trim();
  };
}

function checkoutOrCreate(git, dir, ref) {
  if (spawnSync("git", ["-C", dir, "rev-parse", "--verify", "--quiet", ref], { encoding: "utf8" }).status === 0) {
    git(["checkout", "-q", ref]);
  } else {
    git(["checkout", "-q", "-b", ref]);
  }
}

function commitOnRef({ git, dir, ref, file, content, subject }) {
  checkoutOrCreate(git, dir, ref);
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), content);
  git(["add", "-A"]);
  git(["commit", "-q", "-m", subject]);
  const tip = git(["rev-parse", "HEAD"]);
  git(["checkout", "-q", "main"]);
  return tip;
}

function absorbResolvedIn(git, dir, branch) {
  git(["checkout", "-q", branch]);
  const r = spawnSync("git", ["-C", dir, "merge", "main", "-m", "absorb: merge main into staging"], { encoding: "utf8" });
  assert.notEqual(r.status, 0, "the fixture's conflict actually conflicts");
  writeFileSync(join(dir, "shared.txt"), "resolved\n");
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "absorb: merge main into staging"]);
  git(["checkout", "-q", "main"]);
}

function seedRepo(dir, git) {
  mkdirSync(join(dir, "bin", "lib"), { recursive: true });
  mkdirSync(join(dir, ".sandcastle"), { recursive: true });
  writeFileSync(join(dir, ".gitignore"), "bin/\n.sandcastle/\n");
  copyFileSync(join(ROOT, "bin", "lib", "afksync.sh"), join(dir, "bin", "lib", "afksync.sh"));
  copyFileSync(join(ROOT, "afk-run", "test", "fake-capture.cjs"), join(dir, "fake-capture.cjs"));
  git(["init", "-q", "-b", "main"]);
  git(["config", "user.email", "t@t"]);
  git(["config", "user.name", "t"]);
  writeFileSync(join(dir, "base.txt"), "base\n");
  git(["add", "base.txt", "fake-capture.cjs"]);
  git(["commit", "-q", "-m", "base"]);
}

function fixture() {
  const dir = scratchDir("afkqueue-");
  const git = gitRunner(dir);
  seedRepo(dir, git);
  let n = 0;
  return {
    dir,
    git,
    rev: (ref) => {
      const r = spawnSync("git", ["-C", dir, "rev-parse", "--verify", "--quiet", ref], { encoding: "utf8" });
      return r.status === 0 ? r.stdout.trim() : null;
    },
    commitStaging: (subject) => commitOnRef({ git, dir, ref: BRANCH, file: `f-${++n}.txt`, content: "work\n", subject }),
    commitStagingAt: (file, subject, content = "work\n") => commitOnRef({ git, dir, ref: BRANCH, file, content, subject }),
    commitMain: (subject) => commitOnRef({ git, dir, ref: "main", file: `f-${++n}.txt`, content: "work\n", subject }),
    commitFixed: (ref, subject, content) => commitOnRef({ git, dir, ref, file: "shared.txt", content, subject }),
    absorbResolved: () => absorbResolvedIn(git, dir, BRANCH),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

function collector() {
  const chunks = [];
  return { stream: { write: (s) => chunks.push(s) }, text: () => chunks.join("") };
}

function writeNote(h, number, body) {
  const dir = join(h.dir, ".sandcastle", "outbox");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${number}.md`), body);
}

const noteAt = (h, number) => join(h.dir, ".sandcastle", "outbox", `${number}.md`);

function commitLandedTicket(h, n) {
  h.git(["checkout", "-q", "main"]);
  writeFileSync(join(h.dir, `landed-${n}.txt`), `#${n}\n`);
  h.git(["add", "-A"]);
  h.git(["commit", "-q", "-m", `#${n}: landed earlier`]);
}

export function seeded() {
  const h = fixture();
  h.git(["add", ".gitignore"]);
  h.git(["commit", "-q", "-m", "track the ignore file"]);
  return h;
}

export function withFlag(fn) {
  return flagScope(() => fn());
}

function flagScope(run) {
  const saved = process.env.AFK_GATE_STAGING;
  process.env.AFK_GATE_STAGING = "1";
  return run().finally(() => {
    if (saved === undefined) delete process.env.AFK_GATE_STAGING;
    else process.env.AFK_GATE_STAGING = saved;
  });
}

export { ROOT, BRANCH, fixture, collector, writeNote, noteAt, commitLandedTicket };
