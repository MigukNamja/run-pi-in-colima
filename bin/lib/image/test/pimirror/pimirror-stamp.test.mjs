import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { INPUTS, independentSha, probe, sandboxRoot } from "../../../../../harness/lib/stampvalues.mjs";

test("the render stamps are derived from the template and its baked payloads, with no constant to maintain", () => {
  const root = sandboxRoot();
  try {
    const r = probe(root);
    assert.equal(r.status, 0, r.stderr);
    const [df, afk] = r.stdout.split("\n");
    assert.equal(df, independentSha(root, INPUTS.PIMIRROR_TPL_SHA_DOCKERFILE));
    assert.equal(afk, independentSha(root, INPUTS.PIMIRROR_TPL_SHA_DOCKERFILE_AFK));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("editing the template or one baked payload byte changes the stamp with no edit to pimirror.sh", () => {
  const root = sandboxRoot();
  try {
    const before = probe(root).stdout.split("\n");
    appendTo(root, "bin/lib/slice/tpl/Dockerfile.afk.tpl", "\n");
    const afterTpl = probe(root).stdout.split("\n");
    assert.notEqual(afterTpl[1], before[1], "an AFK template edit re-stamps the AFK image");
    assert.equal(afterTpl[0], before[0], "the interactive image stamp is untouched by an AFK-only template edit");
    appendTo(root, "bin/lib/slice/tpl/ghfetch.sh.tpl", "x");
    const afterPayload = probe(root).stdout.split("\n");
    assert.notEqual(afterPayload[0], afterTpl[0], "a shared payload edit re-stamps the interactive image");
    assert.notEqual(afterPayload[1], afterTpl[1], "a shared payload edit re-stamps the AFK image");
    assert.equal(afterPayload[1], independentSha(root, INPUTS.PIMIRROR_TPL_SHA_DOCKERFILE_AFK));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a tree without the template sources yields an empty stamp the launch gate refuses, never a source-time abort", () => {
  const root = sandboxRoot();
  try {
    rmSync(join(root, "bin", "lib", "slice", "tpl"), { recursive: true, force: true });
    const r = probe(root);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.stdout.split("\n").slice(0, 2), ["", ""]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function appendTo(root, rel, text) {
  const p = join(root, rel);
  writeFileSync(p, readFileSync(p, "utf8") + text);
}
