import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { MODULE, SRC_DIR } from "./proxylifecycle-fixture.mjs";

test("the shipped .sandcastle twin stays byte-identical to the source module", () => {
  const twin = join(resolve(SRC_DIR, "..", "..", ".."), ".sandcastle", "proxylifecycle", "proxylifecycle.mjs");
  if (!existsSync(twin)) return;
  assert.equal(readFileSync(twin, "utf8"), readFileSync(MODULE, "utf8"), ".sandcastle/proxylifecycle/proxylifecycle.mjs is a byte-identical copy of credential-proxy/src/proxylifecycle/proxylifecycle.mjs — regenerate it whenever the source changes");
});

test("bin/migrate-proxy-stage1.sh still invokes the shipped module by name", () => {
  const script = join(resolve(SRC_DIR, "..", "..", ".."), "bin", "migrate-proxy-stage1.sh");
  if (!existsSync(script)) return;
  assert.match(readFileSync(script, "utf8"), /proxylifecycle\.mjs/, "the stage1 migration script must keep invoking .sandcastle/proxylifecycle.mjs");
});
