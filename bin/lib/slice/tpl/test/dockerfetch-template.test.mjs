/**
 * Dockerfetch family — the rendered template's static judgments.
 *
 * The tool-baking step must extract as one runnable POSIX fragment, the
 * helper's fetch order must be direct-first with a bounded retry and a
 * one-shot API fallback, fd's per-arch digest pins must reach the helper's
 * verification argument, and the ripgrep/uv checksum verifications must stay
 * standalone `set -e` statements.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { extractHelper, extractStep } from "./dockerfetch-render.mjs";
import { assertParsedAsPosixSh } from "./dockerfetch-assertkit.mjs";

test("the tool-baking step extracts as one runnable fragment and parses under sh", (t) => {
  const frag = extractStep();
  assert.match(frag, /^set -e;/, "the fragment must keep the step's set -e");
  assertParsedAsPosixSh(t, frag, "toolstep.sh");
});

test("the direct URL is primary with a bounded 6-attempt loop and 5s sleeps", () => {
  const helper = extractHelper();
  assert.match(helper, /\[ "\$i" -lt 6 \] \|\| break/, "the direct retry loop must be bounded at 6 attempts");
  assert.match(helper, /sleep 5/, "the retry loop must sleep 5s between attempts");
  assert.match(helper, /curl -fsSL -o "\$DEST" "\$DIRECT"/, "the direct URL must be the first path tried");
  const tagLookups = helper.match(/curl -fsSL "\$API_TAG"/g) ?? [];
  assert.equal(tagLookups.length, 1, "exactly one tag-lookup request — api.github.com must never sit in a retry loop");
  const assetFetches = helper.match(/releases\/assets\/\$API_ID"/g) ?? [];
  assert.equal(assetFetches.length, 1, "exactly one asset request per fallback");
  assert.match(helper, /-H "Accept: application\/octet-stream"/, "the asset fetch must carry the octet-stream Accept header");
  assert.match(helper, /--arg name "\$ASSET"/, "the asset must be resolved by name, never a hard-coded id");
  assert.match(helper, /select\(\.name == \\\$name\)/, "the jq filter must select the asset by name");
  assert.match(helper, /api\.github\.com\/repos\/\$REPO\/releases\/tags\/\$TAG/, "the fallback resolves by tag");
});

test("fd carries the triaged per-arch digest pins, passed to the helper's verification arg", () => {
  const frag = extractStep();
  assert.match(frag, /x86_64\) FD_SHA256=761c72dc8e120d85b22292063be8a796e2eeb20eb3e4f38b8fa2343ccf3514a7 ;;/);
  assert.match(frag, /aarch64\) FD_SHA256=d76c4317f7d5dba69f8a2a15856c90c777e7f0dd4e85f0de8c76de6992c374d4 ;;/);
  assert.match(frag, /\[ -n "\$FD_SHA256" \] \|\| /, "a missing pin must fail the build, never skip verification");
  assert.match(frag, /ghfetch sharkdp\/fd v10\.5\.0 "[^"]+" "[^"]+" "\$FD_SHA256";/, "the fd pin must reach the helper's sha256 argument");
});

test("ripgrep/uv checksums verify as standalone set -e statements — the AND-OR-list bug stays dead", () => {
  const frag = extractStep();
  assert.match(frag, /^\s*\( cd "\$STAGE" && sha256sum -c rg\.sha256 \);(?: \\)?$/m, "rg verification must be its own statement");
  assert.match(frag, /^\s*\( cd "\$STAGE" && sha256sum -c uv\.sha256 \);(?: \\)?$/m, "uv verification must be its own statement");
  assert.doesNotMatch(frag, /&& cd \/home\/agent/, "the old AND-OR-chained form cannot fail the build under set -e");
  assert.doesNotMatch(frag, /cd \/tmp && sha256sum/, "the old AND-OR-chained form cannot fail the build under set -e");
});
