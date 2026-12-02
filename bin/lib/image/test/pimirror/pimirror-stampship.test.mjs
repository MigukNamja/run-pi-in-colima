import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INPUTS, ROOT, independentSha, probe, sandboxRoot } from "../../../../../harness/lib/stampvalues.mjs";

function shipInto(consumer) {
  return spawnSync(
    "bash",
    ["-c", `set -euo pipefail\ndie() { echo "$*" >&2; exit 1; }\ninfo() { :; }\nsource ${JSON.stringify(join(ROOT, "bin", "lib", "slice", "shipmanifest.sh"))}\ncd ${JSON.stringify(consumer)}\nshipmanifest_ship ${JSON.stringify(join(ROOT, "bin"))}`],
    { encoding: "utf8" },
  );
}

test("shipping into a consumer writes the derived stamps beside the shipped launcher, and a launch there needs no template", () => {
  const consumer = mkdtempSync(join(tmpdir(), "pimirror-consumer-"));
  try {
    const r = shipInto(consumer);
    assert.equal(r.status, 0, r.stderr);
    const values = readFileSync(join(consumer, "bin", "lib", "image", "pimirrorlib", "stampvalues.sh"), "utf8");
    assert.match(values, /^PIMIRROR_TPL_SHA_DOCKERFILE="[0-9a-f]{64}"\nPIMIRROR_TPL_SHA_DOCKERFILE_AFK="[0-9a-f]{64}"\n$/);
    const p = probe(consumer);
    assert.equal(p.status, 0, p.stderr);
    assert.deepEqual(p.stdout.split("\n").slice(0, 2), [
      independentSha(ROOT, INPUTS.PIMIRROR_TPL_SHA_DOCKERFILE),
      independentSha(ROOT, INPUTS.PIMIRROR_TPL_SHA_DOCKERFILE_AFK),
    ]);
  } finally {
    rmSync(consumer, { recursive: true, force: true });
  }
});

test("a stray stampvalues.sh in a full source tree never shadows the live derivation", () => {
  const root = sandboxRoot();
  try {
    writeFileSync(join(root, "bin", "lib", "image", "pimirrorlib", "stampvalues.sh"), `PIMIRROR_TPL_SHA_DOCKERFILE="${"a".repeat(64)}"\nPIMIRROR_TPL_SHA_DOCKERFILE_AFK="${"b".repeat(64)}"\n`);
    const r = probe(root);
    assert.deepEqual(r.stdout.split("\n").slice(0, 2), [
      independentSha(root, INPUTS.PIMIRROR_TPL_SHA_DOCKERFILE),
      independentSha(root, INPUTS.PIMIRROR_TPL_SHA_DOCKERFILE_AFK),
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a partial template tree falls through to the shipped values instead of hashing a subset", () => {
  const root = sandboxRoot();
  try {
    rmSync(join(root, "bin", "lib", "slice", "tpl", "gitcred.sh.tpl"));
    const r = probe(root);
    assert.deepEqual(r.stdout.split("\n").slice(0, 2), ["", ""]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the launch gate refuses when no stamp values exist, even for an unstamped Dockerfile", () => {
  const root = sandboxRoot();
  try {
    rmSync(join(root, "bin", "lib", "slice", "tpl"), { recursive: true, force: true });
    const df = join(root, "Dockerfile.afk");
    writeFileSync(df, "FROM scratch\n");
    const r = probe(root, `pimirror_stamp_ok ${JSON.stringify(df)} "$PIMIRROR_TPL_SHA_DOCKERFILE_AFK" || echo REFUSED >&2`);
    assert.match(r.stderr, /expected: none/);
    assert.match(r.stderr, /REFUSED/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
