import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { cleanEnv } from "../cezarenv.mjs";
import { cpTree } from "../../harness/lib/cptree.mjs";

const GATE = "vito/cezar/cezar-gate.sh";

test("every module cezar-gate.sh imports from the trusted source tree exists in afk-run/src", () => {
  const text = readFileSync(GATE, "utf8");
  const mods = [...text.matchAll(/\$src\/([\w./-]+\.mjs)/g), ...text.matchAll(/\$\{?src\}?\/([\w./-]+\.mjs)/g)].map((m) => m[1]);
  const local = [...text.matchAll(/local mod="\$src\/([\w./-]+\.mjs)"/g)].map((m) => m[1]);
  const all = new Set([...mods, ...local]);
  assert.ok(all.size > 0, "no trusted-src module paths found");
  for (const m of all) assert.ok(existsSync(join("afk-run/src", m)), `${m} missing from afk-run/src`);
});

test("coverage-capture names the cause when the fork-point tree lacks the module", () => {
  const root = mkdtempSync(join(tmpdir(), "cezargate-ts-"));
  mkdirSync(join(root, "vito/cezar"), { recursive: true });
  mkdirSync(join(root, "tmp/trusted/afk-run/src/afksync"), { recursive: true });
  cpTree(GATE, join(root, GATE));
  for (const l of ["gate-common.sh", "gate-preflight.sh", "gate-env.sh", "gate-slots.sh", "gate-lazybase.sh", "gate-load.sh"]) cpTree(`vito/cezar/lib/${l}`, join(root, "vito/cezar/lib", l));
  writeFileSync(join(root, "tmp/fork.sha"), "abc\n");
  const r = spawnSync("bash", [GATE, "coverage-capture"], { cwd: root, encoding: "utf8", env: cleanEnv() });
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /absent from the fork-point tree/);
});
