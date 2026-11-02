/** Seam: chief-reconcile — the image-baked firstmate checkout reconciler (#304).
 * Extracts the printf-baked script from Dockerfile.chief (same extraction as
 * holdscript.test.mjs) and runs the baked text itself through functional
 * offline scenarios: real git repos as seed/checkout stand-ins, no docker. */
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, chmodSync, cpSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const dockerfile = readFileSync(join(repoRoot, "Dockerfile.chief"), "utf8");

function extractBakedScript(marker) {
  const all = dockerfile.split("\n");
  const end = all.findIndex((l) => l.includes(`> /usr/local/bin/${marker}; \\`));
  assert.ok(end !== -1, `chief-reconcile printf redirect not found in Dockerfile.chief`);
  let start = -1;
  for (let i = end; i >= 0; i--) {
    if (all[i].startsWith("RUN printf '%s")) {
      start = i;
      break;
    }
  }
  assert.ok(start !== -1 && start < end, "printf RUN line not found above the chief-reconcile redirect");
  const args = [];
  for (const raw of all.slice(start + 1, end)) {
    const s = raw.trim();
    assert.ok(s.endsWith(" \\"), `printf arg line lacks continuation: ${raw}`);
    const tok = s.slice(0, -1).trim();
    assert.ok(
      (tok.startsWith("'") && tok.endsWith("'")) || (tok.startsWith('"') && tok.endsWith('"')),
      `printf arg is not a quoted token: ${raw}`,
    );
    args.push(tok.slice(1, -1));
  }
  return args.join("\n") + "\n";
}

const script = extractBakedScript("chief-reconcile");

function gitEnv(home) {
  return {
    ...process.env,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_SYSTEM: "/dev/null",
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.com",
    HOME: home,
  };
}

function git(dir, ...args) {
  const r = spawnSync("git", args, { cwd: dir, env: gitEnv(dir), encoding: "utf8" });
  assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout.trim();
}

function makeTwoCommitRepo(dir) {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "README.md"), "v1\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "v1");
  const v1 = git(dir, "rev-parse", "HEAD");
  writeFileSync(join(dir, "README.md"), "v2\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "v2");
  return { v1, v2: git(dir, "rev-parse", "HEAD") };
}

function makeSandbox(t) {
  const root = mkdtempSync(join(tmpdir(), "chiefreconcile-"));
  t?.after?.(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "chief-reconcile"), script);
  return root;
}

function runReconcile(root, args, env = {}) {
  return spawnSync("sh", [join(root, "chief-reconcile"), ...args], {
    cwd: root,
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", ...env },
    encoding: "utf8",
    timeout: 30000,
  });
}

test("chief-reconcile bakes from Dockerfile.chief as a standalone POSIX script", () => {
  assert.match(script, /^#!\/bin\/sh$/m, "the baked script must be a /bin/sh script");
  assert.ok(!script.includes("'"), "the baked text must not need shell quote-escaping (printf tokens are single-quoted)");
  const path = join(mkdtempSync(join(tmpdir(), "chiefreconcile-")), "s");
  writeFileSync(path, script);
  const chk = spawnSync("sh", ["-n", path], { encoding: "utf8" });
  assert.equal(chk.status, 0, `baked script fails sh -n: ${chk.stderr}`);
});

test("chief-reconcile: a stale clean checkout re-seeds to the baked pin; a rerun is a no-op", (t) => {
  const root = makeSandbox(t);
  const src = join(root, "src");
  const { v1, v2 } = makeTwoCommitRepo(src);
  const seed = join(root, "seed");
  cpSync(src, seed, { recursive: true });
  const work = join(root, "work");
  cpSync(src, work, { recursive: true });
  git(work, "checkout", "-q", "--detach", v1);
  assert.notEqual(v1, v2, "fixture sanity: the stale checkout differs from the seed pin");

  const r = runReconcile(root, [seed, work]);
  assert.equal(r.status, 0, `reconcile failed: ${r.stderr}`);
  assert.match(r.stderr, /re-seeded .* at the baked pin /, "the re-seed must say what it did");
  assert.equal(git(work, "rev-parse", "HEAD"), v2, "the checkout now sits at the baked pin");

  const snap = git(work, "status", "--porcelain");
  const r2 = runReconcile(root, [seed, work]);
  assert.equal(r2.status, 0);
  assert.match(r2.stderr, /verified at the baked pin/);
  assert.equal(git(work, "status", "--porcelain"), snap, "the no-op path must not touch the tree");
});

test("chief-reconcile: uncommitted local work is preserved without the flag, discarded with it", (t) => {
  const root = makeSandbox(t);
  const src = join(root, "src");
  const { v2 } = makeTwoCommitRepo(src);
  const seed = join(root, "seed");
  cpSync(src, seed, { recursive: true });

  const dirty = join(root, "dirty");
  cpSync(seed, dirty, { recursive: true });
  writeFileSync(join(dirty, "README.md"), "local work\n");
  const r = runReconcile(root, [seed, dirty]);
  assert.equal(r.status, 0, `preserve path must exit 0: ${r.stderr}`);
  assert.match(r.stderr, /uncommitted local work .* preserved/);
  assert.match(r.stderr, /--force-reseed/);
  assert.equal(readFileSync(join(dirty, "README.md"), "utf8"), "local work\n", "local work must survive the default run");

  const f = runReconcile(root, [seed, dirty], { CHIEF_FORCE_RESEED: "1" });
  assert.equal(f.status, 0, `forced re-seed failed: ${f.stderr}`);
  assert.equal(git(dirty, "rev-parse", "HEAD"), v2);
  assert.equal(readFileSync(join(dirty, "README.md"), "utf8"), "v2\n", "the forced re-seed discards unaccounted local work");

  const dirty2 = join(root, "dirty2");
  cpSync(seed, dirty2, { recursive: true });
  writeFileSync(join(dirty2, "README.md"), "local work\n");
  const f2 = runReconcile(root, ["--force", seed, dirty2]);
  assert.equal(f2.status, 0, `--force failed: ${f2.stderr}`);
  assert.equal(readFileSync(join(dirty2, "README.md"), "utf8"), "v2\n", "--force discards unaccounted local work");
});

test("chief-reconcile: local commits the seed cannot account for are preserved (never force-lost silently)", (t) => {
  const root = makeSandbox(t);
  const src = join(root, "src");
  makeTwoCommitRepo(src);
  const seed = join(root, "seed");
  cpSync(src, seed, { recursive: true });

  const diverged = join(root, "diverged");
  cpSync(seed, diverged, { recursive: true });
  writeFileSync(join(diverged, "EXTRA.md"), "divergent\n");
  git(diverged, "add", "-A");
  git(diverged, "commit", "-qm", "divergent");
  const local = git(diverged, "rev-parse", "HEAD");

  const r = runReconcile(root, [seed, diverged]);
  assert.equal(r.status, 0, `preserve path must exit 0: ${r.stderr}`);
  assert.match(r.stderr, /cannot account for - preserved/);
  assert.equal(git(diverged, "rev-parse", "HEAD"), local, "divergent commits must survive the default run");
});

test("chief-reconcile: a missing checkout is seeded; a missing or broken seed dies with a named error", (t) => {
  const root = makeSandbox(t);
  const seed = join(root, "seed");
  const { v2 } = makeTwoCommitRepo(seed);

  const fresh = join(root, "fresh");
  const r = runReconcile(root, [seed, fresh]);
  assert.equal(r.status, 0, `seed path failed: ${r.stderr}`);
  assert.equal(git(fresh, "rev-parse", "HEAD"), v2, "the fresh checkout sits at the baked pin");

  const miss = runReconcile(root, [join(root, "nope"), fresh]);
  assert.equal(miss.status, 1);
  assert.match(miss.stderr, /seed .* is missing - the image-baked checkout copy is absent; rebuild the image/);
  assert.equal(git(fresh, "rev-parse", "HEAD"), v2, "a failed run must not disturb the checkout");

  const broken = join(root, "broken");
  mkdirSync(broken);
  const br = runReconcile(root, [broken, fresh]);
  assert.equal(br.status, 1);
  assert.match(br.stderr, /is not a usable git checkout/);
});

test("chief-reconcile: the keep-list is untouchable — collision dies, sibling keep state survives a re-seed", (t) => {
  const root = makeSandbox(t);
  const src = join(root, "src");
  const { v1, v2 } = makeTwoCommitRepo(src);
  const seed = join(root, "seed");
  cpSync(src, seed, { recursive: true });

  mkdirSync(join(root, "home"), { recursive: true });
  const collision = join(root, "home", "firstmate");
  cpSync(seed, collision, { recursive: true });
  mkdirSync(join(collision, ".pi"));
  const c = runReconcile(root, [seed, collision]);
  assert.equal(c.status, 1, "a keep-list entry inside the checkout must refuse the re-seed");
  assert.match(c.stderr, /keep-list entry \.pi exists inside .* - re-seeding would destroy keep-list volume state/);
  rmSync(join(collision, ".pi"), { recursive: true });

  mkdirSync(join(root, "home", ".pi"), { recursive: true });
  writeFileSync(join(root, "home", ".pi", "creds"), "keep-me\n");
  const stale = join(root, "home", "stale");
  cpSync(seed, stale, { recursive: true });
  git(stale, "checkout", "-q", "--detach", v1);
  const r = runReconcile(root, [seed, stale]);
  assert.equal(r.status, 0, `re-seed alongside keep state failed: ${r.stderr}`);
  assert.equal(git(stale, "rev-parse", "HEAD"), v2);
  assert.equal(readFileSync(join(root, "home", ".pi", "creds"), "utf8"), "keep-me\n", "the keep-list sibling must survive the re-seed");
  assert.equal(
    readdirSync(join(root, "home")).filter((n) => n.startsWith(".chief-reconcile-")).length,
    0,
    "staging/backup dirs must not leak into the volume home",
  );

  const seedWithKeep = join(root, "seedkeep");
  cpSync(seed, seedWithKeep, { recursive: true });
  mkdirSync(join(seedWithKeep, ".tailscale"));
  const inside = join(root, "homedir", "firstmate");
  mkdirSync(join(root, "homedir"), { recursive: true });
  cpSync(seed, inside, { recursive: true });
  const badSeed = runReconcile(root, [seedWithKeep, inside]);
  assert.equal(badSeed.status, 1, "a seed carrying keep-list state must refuse");
  assert.match(badSeed.stderr, /keep-list entry \.tailscale exists inside the seed/);
});

test("chief-reconcile: a failed repair dies named, leaves the old checkout in place, and leaves no staging debris", (t) => {
  const root = makeSandbox(t);
  const src = join(root, "src");
  const { v1, v2 } = makeTwoCommitRepo(src);
  const seed = join(root, "seed");
  cpSync(src, seed, { recursive: true });

  const stale = join(root, "stale");
  cpSync(src, stale, { recursive: true });
  git(stale, "checkout", "-q", "--detach", v1);
  const staleHead = git(stale, "rev-parse", "HEAD");

  chmodSync(root, 0o500);
  const r = runReconcile(root, [seed, stale]);
  chmodSync(root, 0o755);
  assert.equal(r.status, 1, "an unwritable volume home must fail the reconcile");
  assert.match(r.stderr, /ERROR: \[chief-reconcile\]/);
  assert.equal(git(stale, "rev-parse", "HEAD"), staleHead, "the old checkout must survive a failed repair");
  assert.notEqual(staleHead, v2);
  assert.equal(
    readdirSync(root).filter((n) => n.startsWith(".chief-reconcile-")).length,
    0,
    "no staging debris after a failed repair",
  );
});

test("chief-reconcile: a re-seeded checkout is usable by chief (ownership + shape)", (t) => {
  const root = makeSandbox(t);
  const seed = join(root, "seed");
  const { v2 } = makeTwoCommitRepo(seed);
  const target = join(root, "fresh");

  const r = runReconcile(root, [seed, target]);
  assert.equal(r.status, 0, r.stderr);
  const st = statSync(target);
  if (process.getuid() === 0) {
    assert.equal(st.uid, 1000, "as root the staged tree is chowned to CHIEF_UID");
  } else {
    assert.equal(st.uid, process.getuid(), "the staged tree is owned by the running user");
  }
  assert.equal(git(target, "rev-parse", "HEAD"), v2);
  assert.equal(spawnSync("git", ["status", "--porcelain"], { cwd: target, env: gitEnv(target), encoding: "utf8" }).stdout, "", "the seeded checkout is clean");
});

test("chief-reconcile: bad invocations are refused (usage semantics)", (t) => {
  const root = makeSandbox(t);
  const seed = join(root, "seed");
  makeTwoCommitRepo(seed);

  const noArgs = runReconcile(root, []);
  assert.equal(noArgs.status, 2);
  assert.match(noArgs.stderr, /usage: chief-reconcile \[--force\] SEED_DIR TARGET_DIR/);

  const badFlag = runReconcile(root, ["--wat", seed, join(root, "x")]);
  assert.equal(badFlag.status, 2);
  assert.match(badFlag.stderr, /unknown flag: --wat/);

  const notDir = join(root, "file");
  writeFileSync(notDir, "x");
  const nd = runReconcile(root, [seed, notDir]);
  assert.equal(nd.status, 1);
  assert.match(nd.stderr, /exists but is not a directory/);

  const help = runReconcile(root, ["--help"]);
  assert.equal(help.status, 0);
  assert.match(help.stderr, /usage: chief-reconcile/);
});
