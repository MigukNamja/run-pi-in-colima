import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const INSTALL = new URL("../../../cezar/install.sh", import.meta.url).pathname;

test("install.sh refuses a target that is not a clone of this repo and writes nothing", () => {
  const dir = mkdtempSync(join(tmpdir(), "cezar-scope-"));
  const r = spawnSync("bash", [INSTALL, dir], { encoding: "utf8" });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /supports only clones of this repo/);
  assert.equal(existsSync(join(dir, ".ai")), false);
});
