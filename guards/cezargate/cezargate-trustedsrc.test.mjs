import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { GATE, cleanEnv, gateFixture } from "../gatefixture.mjs";

test("every module cezar-gate.sh imports from the trusted source tree exists in afk-run/src", () => {
  const text = readFileSync(GATE, "utf8");
  const mods = [...text.matchAll(/\$src\/([\w./-]+\.mjs)/g), ...text.matchAll(/\$\{?src\}?\/([\w./-]+\.mjs)/g)].map((m) => m[1]);
  const local = [...text.matchAll(/local mod="\$src\/([\w./-]+\.mjs)"/g)].map((m) => m[1]);
  const all = new Set([...mods, ...local]);
  assert.ok(all.size > 0, "no trusted-src module paths found");
  for (const m of all) assert.ok(existsSync(join("afk-run/src", m)), `${m} missing from afk-run/src`);
});

test("coverage-capture names the cause when the fork-point tree lacks the module", () => {
  const root = gateFixture({
    prefix: "cezargate-ts-",
    dirs: ["vito/cezar", "tmp/trusted/afk-run/src/afksync"],
    files: { "tmp/fork.sha": "abc\n" },
  });
  const r = spawnSync("bash", [GATE, "coverage-capture"], { cwd: root, encoding: "utf8", env: cleanEnv() });
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /absent from the fork-point tree/);
});
