import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { runMirror, tempMirror } from "./ccnscan/helpers.mjs";

const big = Array.from({ length: 310 }, (_, i) => `const a${i} = ${i};`).join("\n") + "\n";

function withNewFile(files) {
  const dir = tempMirror(files);
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src", "fresh.mjs"), big);
  spawnSync("git", ["add", "-A"], { cwd: dir });
  spawnSync("git", ["-c", "user.email=g@t", "-c", "user.name=g", "commit", "-qm", "new"], { cwd: dir });
  return dir;
}

const base = (dir) => spawnSync("git", ["rev-parse", "HEAD~1"], { cwd: dir, encoding: "utf8" }).stdout.trim();

test("#835: the soft block is the last text printed, even when an earlier step failed, and never changes the exit code", () => {
  const dir = withNewFile({ "a.mjs": "export const a = 1;\n" });
  const env = { VERIFY_BASE: base(dir) };
  const ok = runMirror(dir, ["--only", "soft"], env);
  assert.equal(ok.status, 0);
  assert.match(ok.stdout.trimEnd().split("\n").pop(), /^soft-limit: 1 unacknowledged, 0 acknowledged$/);
  assert.ok(ok.stdout.indexOf("== summary") < ok.stdout.indexOf("soft-limit src/fresh.mjs"));
  const failing = runMirror(dir, ["--only", "filelength", "--only", "soft", "--strict"], env);
  assert.equal(failing.status, 1);
  assert.match(failing.stdout.trimEnd().split("\n").pop(), /^soft-limit: 1 unacknowledged, 0 acknowledged$/);
  assert.equal(runMirror(dir, ["--only", "soft"], env).status, 0);
});

test("#835: with no warnings nothing extra is printed after the summary", () => {
  const dir = tempMirror({ "a.mjs": "export const a = 1;\n" });
  writeFileSync(join(dir, "a.mjs"), "export const a = 2;\n");
  spawnSync("git", ["-c", "user.email=g@t", "-c", "user.name=g", "commit", "-qam", "edit"], { cwd: dir });
  const r = runMirror(dir, ["--only", "soft"], { VERIFY_BASE: base(dir) });
  assert.equal(r.status, 0);
  assert.match(r.stdout.trimEnd().split("\n").pop(), /local only/);
});
