import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const ROOT = resolve(import.meta.dirname, "..", "..");
export const RUNNER = join(ROOT, ".github", "scripts", "domains.mjs");
export const MANIFEST = join(ROOT, "domains.json");
export const DOC = join(ROOT, "docs", "architecture", "gates.md");
export const PKG = join(ROOT, "package.json");
export const VERIFY = join(ROOT, ".github", "scripts", "verify-local.sh");

export const manifest = () => JSON.parse(readFileSync(MANIFEST, "utf8"));
export const doc = () => readFileSync(DOC, "utf8");

export function git(args, cwd = ROOT) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

export const tracked = () => git(["ls-files"]).split("\n").filter(Boolean);

export function matches(prefix, path) {
  return path === prefix || path.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`);
}

export function backtickedIn(text, pattern) {
  return [...text.matchAll(new RegExp(`\`(${pattern})\``, "g"))].map((m) => m[1]);
}

export function globToRegExp(glob) {
  const m = glob.match(/^(.*?)\/(\*\*\/)?\*\.test\.mjs$/);
  assert.ok(m, `${glob} is not a <dir>/**/*.test.mjs glob`);
  return new RegExp(`^${m[1].replaceAll(".", "\\.")}/${m[2] ? "(?:[^/]+/)*" : ""}[^/]+\\.test\\.mjs$`);
}

export const rootGlobs = () => manifest().domains.flatMap((d) => d.suite.flatMap((s) => s.rootGlobs ?? []));

export function sweptByRootSuite(file) {
  return rootGlobs().some((glob) => globToRegExp(glob).test(file));
}

export function contractPaths(domain) {
  return (domain.contracts || []).map((c) => c.path);
}

export function fixtureMap() {
  const map = manifest();
  const noop = { command: "node -e \"process.exit(0)\"", tap: false, bite: false, rootGlobs: [] };
  return {
    ...map,
    domains: map.domains.map((domain) => ({ ...domain, suite: [{ ...noop }], requires: [] })),
    contractSuites: [{ path: "test/contract-pin.test.mjs", because: "a fixture contract pin that must always run" }],
  };
}

export function tempRepo({ manifestText = JSON.stringify(fixtureMap(), null, 2) } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "domainmap-"));
  const run = (args) => {
    const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: dir, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")} in fixture: ${r.stderr}`);
  };
  writeFileSync(join(dir, "domains.json"), manifestText);
  mkdirSync(join(dir, "test"), { recursive: true });
  writeFileSync(join(dir, "test", "contract-pin.test.mjs"), "import { test } from 'node:test';\ntest('pin', () => {});\n");
  run(["init", "-q", "-b", "main"]);
  run(["add", "-A"]);
  run(["commit", "-q", "-m", "base"]);
  const base = spawnSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).stdout.trim();
  return { dir, base, commit: (path, content = "x\n") => {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), content);
    run(["add", "-A"]);
    run(["commit", "-q", "-m", `touch ${path}`]);
  } };
}

export function plan(dir, args = []) {
  const r = spawnSync(process.execPath, [RUNNER, "plan", "--root", dir, "--base", "HEAD~1", "--json", ...args], { cwd: dir, encoding: "utf8" });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, json: r.status === 0 ? JSON.parse(r.stdout) : null };
}

export function fallback(dir, args = []) {
  const r = spawnSync(process.execPath, [RUNNER, "plan", "--fallback-all", "--root", dir, "--base", "HEAD~1", ...args], { cwd: dir, encoding: "utf8" });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

export function names(json) {
  return json.selected.map((entry) => entry.name).sort();
}
