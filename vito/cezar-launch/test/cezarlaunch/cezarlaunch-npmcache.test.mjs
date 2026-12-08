import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SETUP = new URL("../../../cezar/lib/setup.sh", import.meta.url).pathname;
const SCRIPT = '. "$1"; sha256_of() { echo x; }; install_libs; echo "cache=${npm_config_cache:-unset}"';

function run(home, extra = {}) {
  const root = mkdtempSync(join(tmpdir(), "cezar-npmc-"));
  const target = join(root, "t");
  mkdirSync(join(root, "bin/lib"), { recursive: true });
  mkdirSync(target);
  writeFileSync(join(target, "package-lock.json"), "{}");
  writeFileSync(join(root, "bin/lib/safeinstall.sh"), 'echo "cache=${npm_config_cache:-unset}" >&2\nmkdir -p node_modules\n');
  const env = { PATH: process.env.PATH, HOME: home, TMPDIR: root, VITO_ROOT: root, TARGET: target, ...extra };
  return spawnSync("bash", ["-c", SCRIPT, "bash", SETUP], { encoding: "utf8", env });
}

test("an unwritable HOME gets a temp npm cache so the library install can run", () => {
  const r = run("/nonexistent/home");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /cache=\S+cezar-npm-cache/);
});

test("a writable HOME keeps npm's default cache", () => {
  const r = run(mkdtempSync(join(tmpdir(), "cezar-home-")));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /cache=unset/);
});

test("an existing HOME that is not writable also gets the temp npm cache", { skip: process.getuid?.() === 0 }, () => {
  const home = mkdtempSync(join(tmpdir(), "cezar-rohome-"));
  chmodSync(home, 0o555);
  const r = run(home);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /cache=\S+cezar-npm-cache/);
});
