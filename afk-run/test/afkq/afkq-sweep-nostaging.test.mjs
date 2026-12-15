import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stagingCommitsAfterSession } from "../../src/afkq/afkq-sweep.mjs";

function repo() {
  const root = mkdtempSync(join(tmpdir(), "nostaging-"));
  const g = (argv) => execFileSync("git", ["-C", root, ...argv], { stdio: "pipe" });
  g(["init", "-q", "-b", "main"]);
  g(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "x"]);
  return { root, g };
}

test("no afk/staging: returns null and writes nothing to stderr", () => {
  const { root } = repo();
  const code = `import { stagingCommitsAfterSession as s } from ${JSON.stringify(new URL("../../src/afkq/afkq-sweep.mjs", import.meta.url).href)}; console.log(JSON.stringify(s(${JSON.stringify(root)})));`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8" });
  assert.equal(r.stderr, "");
  assert.equal(r.stdout.trim(), "null");
});

test("existing afk/staging: count is unchanged", () => {
  const { root, g } = repo();
  g(["branch", "afk/staging"]);
  assert.equal(stagingCommitsAfterSession(root), "0");
});
