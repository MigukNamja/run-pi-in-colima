import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, rmSync, symlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { stripFileTrace } from "./suite-guard.mjs";

const LINKED = ["node_modules", "vito/front-end/node_modules"];

export const IN_CLONE_ENV = "SUITE_IN_CLONE";

export const REPO_LOCATION_FILE = join(import.meta.dirname, "verifylocallib", "repo-location.txt");

export function repoLocationKeys() {
  const keys = readFileSync(REPO_LOCATION_FILE, "utf8").split("\n").map((line) => line.trim()).filter((line) => line !== "");
  assert(keys.length > 0, `${REPO_LOCATION_FILE} names no git location key, and every scrub built from it is a scrub of nothing — a leaked GIT_DIR keeps aiming the suite's git at the tree running it`);
  assert(new Set(keys).size === keys.length, `${REPO_LOCATION_FILE} names ${keys.length} keys with ${keys.length - new Set(keys).size} of them twice, so a reader that deduplicates and a reader that does not strip different sets`);
  assert(keys.every((key) => /^GIT_[A-Z_]+$/.test(key)), `${REPO_LOCATION_FILE} names a key that is not a GIT_ variable (${keys.filter((key) => !/^GIT_[A-Z_]+$/.test(key)).join(", ")}), and a scrub of one takes an unrelated variable with it`);
  return keys;
}

const REPO_LOCATION = repoLocationKeys();

const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"];

export function withoutRepoLocation(env = process.env) {
  assert(typeof env === "object" && env !== null, `withoutRepoLocation copied ${JSON.stringify(env)} to drop the git location a hook exported, and spreading anything else fills the child's environment with the characters of a string`);
  const out = { ...env };
  for (const k of REPO_LOCATION) delete out[k];
  assert(REPO_LOCATION.every((k) => !(k in out)), `withoutRepoLocation returned an environment that still carries ${REPO_LOCATION.filter((k) => k in out).join(", ")}, and a leaked GIT_DIR sends the suite's git commands at the host tree instead of the clone`);
  return out;
}

const git = (args, opts = {}) => {
  assert(Array.isArray(args) && args.length > 0 && args.every((a) => typeof a === "string"), `git was handed ${JSON.stringify(args)}, and every caller in this file spells its arguments out — spawnSync passes each element to the process as it is`);
  assert(opts.cwd === undefined || (typeof opts.cwd === "string" && opts.cwd.length > 0), `git ran ${JSON.stringify(args)} in ${JSON.stringify(opts.cwd)}, and the callers name the clone or the source tree on purpose — a blank cwd runs it in the process's own directory`);
  return spawnSync("git", args, { ...opts, env: withoutRepoLocation() });
};

export function isRepoRoot(dir) {
  assert(typeof dir === "string" && dir.length > 0, `isRepoRoot was asked about ${JSON.stringify(dir)}, and its caller asks about the directory the suite started in — a blank answer is not a tree, it is the process's own`);
  const r = git(["rev-parse", "--show-toplevel"], { cwd: dir, encoding: "utf8" });
  if (r.status !== 0) return false;
  const top = r.stdout.trim();
  assert(top.length > 0 && existsSync(top), `git printed ${JSON.stringify(top)} as the toplevel of ${JSON.stringify(dir)} and exited 0, so it named a directory that exists — an empty one would make the comparison below throw and read every directory as not a root`);
  try {
    return realpathSync(top) === realpathSync(dir);
  } catch {
    return false;
  }
}

function listed(root, flag) {
  assert(typeof root === "string" && root.length > 0, `listed asked git which files under ${JSON.stringify(root)} it carries, and the overlay reads the answer as the files to move into the clone`);
  assert(flag === "-d" || flag === "-o", `listed asked git for ${JSON.stringify(flag)}, and the overlay asks for exactly the deleted and the untracked — any other flag fails the command and reads back as an empty list`);
  const r = git(["ls-files", "-z", flag, "--exclude-standard"], { cwd: root, encoding: "utf8" });
  return r.status === 0 ? r.stdout.split("\0").filter(Boolean) : [];
}

const HEAD_DIFF = ["diff", "--no-ext-diff", "--no-renames", "-z", "--name-status", "HEAD"];

function changedAgainstHead(root) {
  assert(typeof root === "string" && root.length > 0, `changedAgainstHead diffed ${JSON.stringify(root)} against its HEAD, and the clone carries the answer — a blank root diffs the process's own directory`);
  const r = git(HEAD_DIFF, { cwd: root, encoding: "utf8" });
  const kept = [];
  const gone = [];
  if (r.status !== 0) return { kept, gone };
  const parts = r.stdout.split("\0");
  assert(parts.length % 2 === 1, `git printed ${parts.length} NUL-separated fields for ${JSON.stringify(root)}'s changes, and -z --name-status ends every status with its path — an even count pairs a path with a status and moves the wrong files`);
  for (let i = 0; i < parts.length - 1; i += 2) (parts[i][0] === "D" ? gone : kept).push(parts[i + 1]);
  return { kept, gone };
}

function overlayWorkingTree(root, dir) {
  assert(typeof root === "string" && root.length > 0 && typeof dir === "string" && dir.length > 0, `overlayWorkingTree moved ${JSON.stringify(root)}'s uncommitted changes into ${JSON.stringify(dir)}, and it deletes what the change deleted on the way`);
  assert(resolve(root) !== resolve(dir), `overlayWorkingTree was asked to delete files under ${JSON.stringify(dir)} while copying from ${JSON.stringify(root)} — the same directory would delete the changes it is meant to carry`);
  const { kept, gone } = changedAgainstHead(root);
  for (const rel of [...listed(root, "-d"), ...gone]) rmSync(join(dir, rel), { force: true, recursive: true });
  for (const rel of [...kept, ...listed(root, "-o")]) {
    const src = join(root, rel);
    if (!existsSync(src) || !lstatSync(src).isFile()) continue;
    const dest = join(dir, rel);
    mkdirSync(dirname(dest), { recursive: true });
    rmSync(dest, { force: true, recursive: true });
    copyFileSync(src, dest);
  }
}

function carryOriginMain(root, dir) {
  assert(typeof root === "string" && root.length > 0 && typeof dir === "string" && dir.length > 0, `carryOriginMain was asked to carry ${JSON.stringify(root)}'s remote-tracking main into ${JSON.stringify(dir)}, and a blank tree would resolve the clone's base against a repository other than the one just cloned`);
  const found = git(["rev-parse", "--verify", "-q", "refs/remotes/origin/main"], { cwd: root, encoding: "utf8" });
  const sha = found.stdout.trim();
  if (found.status !== 0 || sha === "") return;
  assert(sha.length === 40, `the source's refs/remotes/origin/main resolved to ${JSON.stringify(sha)}, which is not a full commit sha, and a clone pointed at it judges the whole-tree gate against a history nobody carried`);
  const set = git(["update-ref", "refs/remotes/origin/main", sha], { cwd: dir, encoding: "utf8" });
  assert(set.status === 0, `the clone refused to set origin/main to ${sha}: ${(set.stderr || "").trim()}`);
  const held = git(["cat-file", "-e", `${sha}^{commit}`], { cwd: dir, encoding: "utf8" });
  assert(held.status === 0, `the clone does not carry ${sha} as a commit, and a base ref the scanner cannot resolve reads as no base at all and skips the cap-cross rule instead of judging the tree`);
  const check = git(["rev-parse", "origin/main"], { cwd: dir, encoding: "utf8" }).stdout.trim();
  assert(check === sha, `the clone's origin/main reads ${check} after the update wrote ${sha}, and a base ref resolving to a different commit measures the suite's gate against a history the source never carried`);
}

export function createSuiteClone(root) {
  assert(typeof root === "string" && root.length > 0, `createSuiteClone cloned ${JSON.stringify(root)} into its own tmp directory, and the suite runs there so a concurrent merge in the live tree cannot read as drift`);
  const parent = join(root, "tmp");
  mkdirSync(parent, { recursive: true });
  const dir = mkdtempSync(join(parent, "suite-clone-"));
  let r = git(["clone", "-q", "--local", root, dir], { encoding: "utf8" });
  if (r.status !== 0) {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    r = git(["clone", "-q", "--no-hardlinks", root, dir], { encoding: "utf8" });
  }
  if (r.status !== 0) {
    rmSync(dir, { recursive: true, force: true });
    throw new Error(`suite clone failed: ${(r.stderr || "").trim()}`);
  }
  const head = git(["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).stdout.trim();
  const co = git(["checkout", "-q", "--detach", head], { cwd: dir, encoding: "utf8" });
  if (co.status !== 0) {
    rmSync(dir, { recursive: true, force: true });
    throw new Error(`suite clone checkout failed: ${(co.stderr || "").trim()}`);
  }
  assert(existsSync(join(dir, ".git")), `git cloned ${JSON.stringify(root)} into ${JSON.stringify(dir)} and checked it out, so the directory is a repository — the suite's own git commands run in it and would read the live tree's state otherwise`);
  carryOriginMain(root, dir);
  overlayWorkingTree(root, dir);
  for (const rel of LINKED) {
    if (existsSync(join(root, rel))) symlinkSync(join(root, rel), join(dir, rel));
  }
  return dir;
}

export function removeSuiteClone(dir) {
  assert(typeof dir === "string" && dir.length > 0, `removeSuiteClone was handed ${JSON.stringify(dir)} to delete, and it deletes recursively — a blank path is the process's own directory`);
  assert(dir.includes("suite-clone-"), `removeSuiteClone was handed ${JSON.stringify(dir)}, and only a directory createSuiteClone made under tmp belongs to a run — deleting anything else erases a tree this process did not create`);
  rmSync(dir, { recursive: true, force: true });
}

const STALE_MS = 60 * 60 * 1000;

export function sweepStaleClones(root, now = Date.now()) {
  assert(typeof root === "string" && root.length > 0, `sweepStaleClones looked for old clones under ${JSON.stringify(root)}, and a blank root sweeps the process's own tmp directory`);
  assert(Number.isFinite(now), `sweepStaleClones compared every clone's age against ${JSON.stringify(now)}, and a comparison with NaN is false for every directory — the sweep would run forever and delete nothing`);
  const parent = join(root, "tmp");
  if (!existsSync(parent)) return [];
  const stuck = [];
  for (const name of readdirSync(parent)) {
    if (!name.startsWith("suite-clone-")) continue;
    try {
      const p = join(parent, name);
      if (now - statSync(p).mtimeMs > STALE_MS) rmSync(p, { recursive: true, force: true });
    } catch (e) {
      stuck.push(`${name}: ${e.message}`);
    }
  }
  return stuck;
}

export function cleanFixtureEnv(env = process.env) {
  assert(typeof env === "object" && env !== null, `cleanFixtureEnv scrubbed ${JSON.stringify(env)} before handing it to a fixture, and spreading a non-object leaves the fixture's environment empty rather than scrubbed`);
  const out = { ...env, [IN_CLONE_ENV]: "" };
  for (const k of Object.keys(out)) if (k.startsWith("GIT_")) delete out[k];
  delete out.SUITE_TELEMETRY_DIR;
  assert(!Object.keys(out).some((k) => k.startsWith("GIT_")), `cleanFixtureEnv returned an environment that still carries ${Object.keys(out).filter((k) => k.startsWith("GIT_")).join(", ")}, and a fixture that inherits a hook's git location runs its commits in the host tree`);
  if (out.NODE_OPTIONS) out.NODE_OPTIONS = stripFileTrace(out.NODE_OPTIONS);
  return out;
}

function reportUnswept(stuck) {
  assert(Array.isArray(stuck), `reportUnswept names ${typeof stuck} as the clones the sweep could not read, and a caller that cannot tell that from a clean sweep reports a tmp directory it did not clean`);
  assert(stuck.every((s) => typeof s === "string" && s !== ""), `reportUnswept prints ${JSON.stringify(stuck.find((s) => typeof s !== "string" || s === ""))} as a clone the sweep could not read, and a blank one names no directory the operator could go and sweep by hand`);
  if (stuck.length) process.stderr.write(`suite-clone: ${stuck.length} stale clone(s) could not be swept (${stuck.join("; ")}) — they stay on disk until the next sweep can read them\n`);
}

export function runInClone(root, argv) {
  assert(typeof root === "string" && root.length > 0, `runInClone spawned the suite in a clone of ${JSON.stringify(root)}, which test-parallel resolves from its own working directory`);
  assert(Array.isArray(argv) && argv.length > 0, `runInClone was asked to run ${JSON.stringify(argv)} in the clone, and an empty argv starts node's read-eval-print loop on the inherited stdio, which hangs the shard instead of failing it`);
  reportUnswept(sweepStaleClones(root));
  const dir = createSuiteClone(root);
  return new Promise((resolveChild) => {
    const child = spawn(process.execPath, argv, { cwd: dir, stdio: "inherit", env: { CEZAR_FLAKY_LEDGER: join(root, "tmp", "flaky-ledger.ndjson"), ...withoutRepoLocation(), [IN_CLONE_ENV]: "1" } });
    const forward = (sig) => {
      assert(SIGNALS.includes(sig), `forward installed a ${JSON.stringify(sig)} handler that kills the clone's child, and SIGNALS is the list done() unregisters when the child exits — a signal outside it leaves a listener on the shard that outlives the run and kills the next one`);
      assert(typeof sig === "string" && sig.length > 0, `forward asked the parent process for a ${JSON.stringify(sig)} listener, and process.on throws on a name that is not a signal — the clone would exist and never run`);
      return () => child.kill(sig);
    };
    const handlers = { SIGINT: forward("SIGINT"), SIGTERM: forward("SIGTERM"), SIGHUP: forward("SIGHUP") };
    for (const [sig, handler] of Object.entries(handlers)) process.on(sig, handler);
    const done = (code) => {
      assert(code === null || typeof code === "number", `done closed the run on ${JSON.stringify(code)}, which is what the child's close event carries — an exit code, or null when a signal killed it — and 1 when the spawn failed`);
      assert(dir.startsWith(join(root, "tmp")), `done deletes ${JSON.stringify(dir)} once the child is gone, and that directory is the clone this run made under ${JSON.stringify(root)} — anything outside it is a tree this run does not own`);
      for (const [sig, handler] of Object.entries(handlers)) process.off(sig, handler);
      removeSuiteClone(dir);
      resolveChild(code);
    };
    child.on("error", () => done(1));
    child.on("close", (code, sig) => done(code ?? (sig ? 128 + (({ SIGINT: 2, SIGTERM: 15, SIGHUP: 1 })[sig] ?? 9) : 1)));
  });
}