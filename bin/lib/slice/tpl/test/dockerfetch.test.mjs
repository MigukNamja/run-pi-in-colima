
import { test } from "node:test";
import assert from "node:assert/strict";
import { bakedHelper, extractGitleaksStep, extractHelper, renderedAfk, renderedTui } from "./dockerfetch-render.mjs";
import { assertParsedAsPosixSh } from "./dockerfetch-assertkit.mjs";

test("the ghfetch helper has ONE source and both Dockerfiles bake it byte-identically (#497)", (t) => {
  assertParsedAsPosixSh(t, extractHelper(), "ghfetch.sh");
  assert.equal(bakedHelper(renderedTui()), extractHelper(), "the interactive Dockerfile must bake bin/lib/slice/tpl/ghfetch.sh.tpl verbatim — a divergence would ship a different helper than the suite tests");
  assert.equal(bakedHelper(renderedAfk()), extractHelper(), "the AFK Dockerfile must bake the same helper, so a fresh sandbox commits without downloading anything");
});

test("the gitleaks step is the FIRST consumer in both Dockerfiles — a commit-time install needs no network (#497)", () => {
  for (const [name, text] of [["Dockerfile.tpl", renderedTui()], ["Dockerfile.afk.tpl", renderedAfk()]]) {
    const step = extractGitleaksStep(text);
    assert.match(step, /GL_SHA256="?[0-9a-f]{64}/, `${name}: the digest must be baked, never fetched`);
    assert.match(step, /gitleaks version/, `${name}: the step must prove the binary runs`);
    assert.match(step, /gitleaks_\$\{GL_VERSION\}_linux_\$\{GL_ARCH\}\.tar\.gz/, `${name}: the asset name is built from the pinned version, never a hard-coded file`);
  }
});
