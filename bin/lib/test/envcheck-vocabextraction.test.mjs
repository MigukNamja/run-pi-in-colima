/**
 * #347: the tracked forwards.mjs is the FORWARDABLE_NAMES vocabulary —
 * the bash extraction reads it exactly and every absence/broken-export
 * shape fails closed.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FORWARDS_MJS, LIB, runLib, withEnvFile } from "./envcheck-helpers.mjs";

test("#347: the tracked forwards.mjs exports FORWARDABLE_NAMES and the bash extraction reads it exactly — one literal, two readers, atomic drift", () => {
  const src = readFileSync(FORWARDS_MJS, "utf8");
  const m = src.match(/export const FORWARDABLE_NAMES = \[([^\]]*)\]/);
  assert.ok(m, "forwards.mjs must carry the exported FORWARDABLE_NAMES literal");
  const literal = m[1].split(",").map((s) => s.trim().replace(/^"|"$/g, "")).filter(Boolean);
  const r = runLib(`env_forwardable_names "${FORWARDS_MJS}"`);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.stdout.trim().split(/\s+/), literal);
  assert.ok(literal.includes("GH_TOKEN"), "GH_TOKEN is forwardable — the store is its one proxy-mode source");
  assert.ok(!literal.includes("GREENPT_API_KEY"), "a provider key is never on the forwardable vocabulary");
});

test("#347: env_forwardable_names refuses when node is absent (fail-closed, no silent pass)", () => {
  const r = spawnSync("/bin/bash", ["-c", 'source "$LIB" || exit 9\nenv_forwardable_names "$1"', "run", "--", FORWARDS_MJS], {
    encoding: "utf8",
    env: { ...process.env, PATH: "/nonexistent-envcheck-stub", LIB },
  });
  assert.equal(r.status, 1, "a missing node must refuse, never pass");
  assert.match(r.stderr, /node not found/);
});

test("#347: env_forwardable_names refuses when forwards.mjs is missing", () => {
  withEnvFile("GH_TOKEN=\n", (f) => {
    const mjs = join(f, "..", "forwards.mjs");
    const r = runLib(`env_forwardable_names "${mjs}"`);
    assert.equal(r.status, 1, "a missing vocabulary file must refuse, never pass");
    assert.match(r.stderr, /forwards\.mjs missing/);
    assert.match(r.stderr, /bin\/init-repo\.sh/);
  });
});

test("#347: env_forwardable_names refuses a forwards.mjs without a usable FORWARDABLE_NAMES export", () => {
  const dir = mkdtempSync(join(tmpdir(), "envcheck-fwd-"));
  const mjs = join(dir, "forwards.mjs");
  writeFileSync(mjs, "export const OTHER = [];\n");
  try {
    const r = runLib(`env_forwardable_names "${mjs}"`);
    assert.equal(r.status, 1, "a module without the export must refuse, never pass");
    assert.match(r.stderr, /FORWARDABLE_NAMES/);
    assert.match(r.stderr, /never skips this check/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#347: env_forwardable_names refuses a syntactically broken forwards.mjs", () => {
  const dir = mkdtempSync(join(tmpdir(), "envcheck-fwd-"));
  const mjs = join(dir, "forwards.mjs");
  writeFileSync(mjs, "export const FORWARDABLE_NAMES = ;\n");
  try {
    const r = runLib(`env_forwardable_names "${mjs}"`);
    assert.equal(r.status, 1, "an unparseable module must refuse, never pass");
    assert.match(r.stderr, /cannot read the forwardable vocabulary/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
