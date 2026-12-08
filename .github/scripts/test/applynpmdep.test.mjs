import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnBackstopMs } from "../../../harness/lib/spawnbackstop.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const SCRIPT = join(ROOT, ".github", "scripts", "apply-npm-dep.mjs");
const DIRS = [];

const lock = (version) => JSON.stringify({
  name: "fixture", lockfileVersion: 3,
  packages: { "": { name: "fixture" }, "node_modules/dependency-cruiser": { version } },
});

function setup(lockVersion = "18.8.0", npmOverrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), "applynpm-"));
  DIRS.push(dir);
  const record = join(dir, "calls.log");
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "fixture", devDependencies: { "dependency-cruiser": "18.8.0" } }, null, 2));
  writeFileSync(join(dir, "package-lock.json"), lock(lockVersion));
  const npm = `#!/usr/bin/env node
const fs = require("fs");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.BIN_RECORD, "npm " + args.join(" ") + "\\n");
if (args[0] === "install") {
  if (process.env.BIN_INSTALL_FAIL === "1") { process.stderr.write("npm ERR! simulated\\n"); process.exit(1); }
  const spec = args[1].split("@").pop();
  const resolved = process.env.BIN_RESOLVED ?? (/^\\d/.test(spec) ? spec : "18.9.0");
  const lockDoc = JSON.parse(fs.readFileSync("package-lock.json", "utf8"));
  lockDoc.packages["node_modules/dependency-cruiser"].version = resolved;
  fs.writeFileSync("package-lock.json", JSON.stringify(lockDoc, null, 2));
  const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
  const caret = process.env.BIN_SAVE_CARET === "1" || !args.includes("--save-exact");
  pkg.devDependencies["dependency-cruiser"] = (caret ? "^" : "") + resolved;
  fs.writeFileSync("package.json", JSON.stringify(pkg, null, 2));
  process.exit(0);
}
if (args[0] === "test") process.exit(process.env.BIN_SUITE_FAIL === "1" ? 1 : 0);
process.exit(2);
`;
  writeFileSync(join(dir, "npm"), npm, { mode: 0o755 });
  spawnSync("git", ["init", "-q"], { cwd: dir });
  spawnSync("git", ["add", "-A"], { cwd: dir });
  spawnSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "fixture"], { cwd: dir });
  const env = { HOME: dir, BIN_RECORD: record, PATH: `${dir}:${process.env.PATH}`, GH_CONFIG_DIR: "" };
  return { dir, record, env, npm };
}

function run(f, args = [], env = {}) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { cwd: f.dir, encoding: "utf8", env: { ...f.env, ...env }, timeout: spawnBackstopMs() });
}
const calls = (f) => readFileSync(f.record, "utf8");

test("#1446 the npm apply installs, reads the lock back, and runs the suites", () => {
  const f = setup();
  const r = run(f, ["dependency-cruiser@18.9.0", "--npm", join(f.dir, "npm")]);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(calls(f), /^npm install dependency-cruiser@18\.9\.0 --no-audit --no-fund --save-exact/m);
  assert.match(calls(f), /^npm test/m);
  assert.match(r.stdout, /installed dependency-cruiser 18\.8\.0 -> 18\.9\.0/);
  assert.match(r.stdout, /reversible with `git checkout -- package\.json package-lock\.json && npm ci`/);
  assert.equal(JSON.parse(readFileSync(join(f.dir, "package-lock.json"), "utf8")).packages["node_modules/dependency-cruiser"].version, "18.9.0");
});

test("#1446 a dirty manifest or lock refuses before npm is ever invoked", () => {
  const f = setup();
  writeFileSync(join(f.dir, "package-lock.json"), lock("18.8.0").replace("18.8.0", "18.8.1"));
  const r = run(f, ["dependency-cruiser@18.9.0", "--npm", join(f.dir, "npm")]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /uncommitted edits/);
  assert.equal(existsSync(f.record), false, "npm must never be invoked on a dirty tree");
});

test("#1446 a failed install, a resolved version that is not the exact ask, and red suites each refuse with the revert named", () => {
  const install = setup();
  const r1 = run(install, ["dependency-cruiser@18.9.0", "--npm", join(install.dir, "npm")], { BIN_INSTALL_FAIL: "1" });
  assert.equal(r1.status, 1);
  assert.match(r1.stderr, /install .* failed .*revert with/);

  const resolved = setup();
  const r2 = run(resolved, ["dependency-cruiser@18.9.0", "--npm", join(resolved.dir, "npm")], { BIN_RESOLVED: "19.0.0" });
  assert.equal(r2.status, 1);
  assert.match(r2.stderr, /exact version 18\.9\.0 but the lock resolved 19\.0\.0/);

  const suites = setup();
  const r3 = run(suites, ["dependency-cruiser@18.9.0", "--npm", join(suites.dir, "npm")], { BIN_SUITE_FAIL: "1" });
  assert.equal(r3.status, 1);
  assert.match(r3.stderr, /suites are red .*revert with `git checkout -- package\.json package-lock\.json && npm ci`/);

  const caret = setup();
  const r4 = run(caret, ["dependency-cruiser@18.9.0", "--npm", join(caret.dir, "npm")], { BIN_SAVE_CARET: "1" });
  assert.equal(r4.status, 1);
  assert.match(r4.stderr, /saved the range "\^18\.9\.0", not the exact version 18\.9\.0/);
});

test("#1446 usage refuses a bare name and prints the preconditions", () => {
  const f = setup();
  const bare = run(f, ["dependency-cruiser"]);
  assert.equal(bare.status, 2);
  assert.match(bare.stderr, /preconditions, up front/);
  const help = spawnSync(process.execPath, [SCRIPT, "--help"], { encoding: "utf8", timeout: spawnBackstopMs() });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /GET-only/);
});

test.after(() => { for (const d of DIRS) rmSync(d, { recursive: true, force: true }); });
