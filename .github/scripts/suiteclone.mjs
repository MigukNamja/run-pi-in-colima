import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, statSync, rmSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";

const LINKED = ["node_modules", "vito/front-end/node_modules"];

export const IN_CLONE_ENV = "SUITE_IN_CLONE";

export function isRepoRoot(dir) {
  const r = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd: dir, encoding: "utf8" });
  if (r.status !== 0) return false;
  try {
    return realpathSync(r.stdout.trim()) === realpathSync(dir);
  } catch {
    return false;
  }
}

function listed(root, flag) {
  const r = spawnSync("git", ["ls-files", "-z", flag, "--exclude-standard"], { cwd: root, encoding: "utf8" });
  return r.status === 0 ? r.stdout.split("\0").filter(Boolean) : [];
}

const HEAD_DIFF = ["diff", "--no-ext-diff", "--no-renames", "-z", "--name-status", "HEAD"];

function changedAgainstHead(root) {
  const r = spawnSync("git", HEAD_DIFF, { cwd: root, encoding: "utf8" });
  const kept = [];
  const gone = [];
  if (r.status !== 0) return { kept, gone };
  const parts = r.stdout.split("\0");
  for (let i = 0; i < parts.length - 1; i += 2) (parts[i][0] === "D" ? gone : kept).push(parts[i + 1]);
  return { kept, gone };
}

function overlayWorkingTree(root, dir) {
  const { kept, gone } = changedAgainstHead(root);
  for (const rel of [...listed(root, "-d"), ...gone]) rmSync(join(dir, rel), { force: true, recursive: true });
  for (const rel of [...kept, ...listed(root, "-o")]) {
    const src = join(root, rel);
    if (!existsSync(src) || !lstatSync(src).isFile()) continue;
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    rmSync(join(dir, rel), { force: true, recursive: true });
    copyFileSync(src, join(dir, rel));
  }
}

export function createSuiteClone(root) {
  const parent = join(root, "tmp");
  mkdirSync(parent, { recursive: true });
  const dir = mkdtempSync(join(parent, "suite-clone-"));
  let r = spawnSync("git", ["clone", "-q", "--local", root, dir], { encoding: "utf8" });
  if (r.status !== 0) {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    r = spawnSync("git", ["clone", "-q", "--no-hardlinks", root, dir], { encoding: "utf8" });
  }
  if (r.status !== 0) {
    rmSync(dir, { recursive: true, force: true });
    throw new Error(`suite clone failed: ${(r.stderr || "").trim()}`);
  }
  const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).stdout.trim();
  const co = spawnSync("git", ["checkout", "-q", "--detach", head], { cwd: dir, encoding: "utf8" });
  if (co.status !== 0) {
    rmSync(dir, { recursive: true, force: true });
    throw new Error(`suite clone checkout failed: ${(co.stderr || "").trim()}`);
  }
  overlayWorkingTree(root, dir);
  for (const rel of LINKED) {
    if (existsSync(join(root, rel))) symlinkSync(join(root, rel), join(dir, rel));
  }
  return dir;
}

export function removeSuiteClone(dir) {
  rmSync(dir, { recursive: true, force: true });
}

const STALE_MS = 60 * 60 * 1000;

export function sweepStaleClones(root, now = Date.now()) {
  const parent = join(root, "tmp");
  if (!existsSync(parent)) return;
  for (const name of readdirSync(parent)) {
    if (!name.startsWith("suite-clone-")) continue;
    const p = join(parent, name);
    try {
      if (now - statSync(p).mtimeMs > STALE_MS) rmSync(p, { recursive: true, force: true });
    } catch {}
  }
}

export function cleanFixtureEnv(env = process.env) {
  const out = { ...env, [IN_CLONE_ENV]: "" };
  for (const k of Object.keys(out)) if (k.startsWith("GIT_")) delete out[k];
  delete out.SUITE_TELEMETRY_DIR;
  if (out.NODE_OPTIONS) out.NODE_OPTIONS = out.NODE_OPTIONS.replace(/\s*--require\s+\S*suite-filetrace\.cjs/g, "").trim();
  return out;
}

export function runInClone(root, argv) {
  sweepStaleClones(root);
  const dir = createSuiteClone(root);
  return new Promise((resolve) => {
    const child = spawn(process.execPath, argv, { cwd: dir, stdio: "inherit", env: { CEZAR_FLAKY_LEDGER: join(root, "tmp", "flaky-ledger.ndjson"), ...process.env, [IN_CLONE_ENV]: "1" } });
    const forward = (sig) => () => child.kill(sig);
    const handlers = { SIGINT: forward("SIGINT"), SIGTERM: forward("SIGTERM"), SIGHUP: forward("SIGHUP") };
    for (const [sig, h] of Object.entries(handlers)) process.on(sig, h);
    const done = (code) => {
      for (const [sig, h] of Object.entries(handlers)) process.off(sig, h);
      removeSuiteClone(dir);
      resolve(code);
    };
    child.on("error", () => done(1));
    child.on("close", (code, sig) => done(code ?? (sig ? 128 + (({ SIGINT: 2, SIGTERM: 15, SIGHUP: 1 })[sig] ?? 9) : 1)));
  });
}
