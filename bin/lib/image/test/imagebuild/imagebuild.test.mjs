/**
 * Seam: bin/lib/image/imagebuild.sh with its bin/lib/image/imagebuildlib topic modules
 * (build, smoke, pistate, frontend) — the build-if-needed family's owner
 * suite. This entry keeps the module-shape census and the static delegation
 * pins (the decision is image_ensure's, and no call site keeps its own
 * copy); the topic siblings continue the family (imagebuild-helpers.mjs is
 * the one import surface): hash, probe, build, forced, pipackages, pistate,
 * ensure, ensureguards.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { LIB, MODULES } from "./imagebuild-helpers.mjs";

test("module exists with the policy functions", () => {
  assert.ok(existsSync(LIB), "bin/lib/image/imagebuild.sh must exist");
  const srcs = [LIB, ...MODULES].map((p) => readFileSync(p, "utf8"));
  for (const fn of ["image_tag_from_runner()", "image_hash_compute()", "image_up_to_date()", "image_build()", "image_cache_defeat()", "image_build_forced()", "image_build_maybe_forced()", "image_ensure()", "image_smoke_afk()", "image_hash_write()", "pi_state_packages()", "pi_state_manifest()", "pi_state_fresh()", "pi_state_write()", "pi_state_diff()", "frontend_baked_read()", "frontend_label_read()", "frontend_label_stamp()", "frontend_tree_ensure()"]) {
    const hits = srcs.filter((s) => s.includes(fn)).length;
    assert.equal(hits, 1, `the policy must define ${fn} exactly once across the entry and its topic modules, found ${hits}`);
  }
  const buildSrc = readFileSync(MODULES[0], "utf8");
  assert.match(buildSrc, /shasum -a 256/, "hash path must use shasum -a 256");
  assert.match(buildSrc, /sha256sum/, "hash fallback must use sha256sum");
});

test("launchers delegate the hash write to image_ensure — no-op rebuilds never count fresh", () => {
  const lib = readFileSync(resolve(import.meta.dirname, "..", "..", "..", "..", "..", "bin", "lib", "launcherlib.sh"), "utf8");
  assert.ok(lib.includes("image_ensure "), "launcherlib.sh must delegate the decision to image_ensure");
  assert.equal(lib.split("image_ensure ").length - 1, 2, "launcherlib.sh: exactly one decision call per image kind");
  assert.ok(!lib.includes("image_hash_write "), "launcherlib.sh: the hash write lives inside image_ensure, after the verified build");
  for (const tpl of ["bin/lib/slice/tpl/tui.sh.tpl", "bin/lib/slice/tpl/afk.sh.tpl"]) {
    const src = readFileSync(tpl, "utf8");
    assert.ok(src.includes("launcher_ensure_image "), `${tpl} must delegate via launcher_ensure_image`);
    assert.equal(src.split("launcher_ensure_image ").length - 1, 1, `${tpl}: exactly one decision call`);
    assert.ok(!src.includes("image_hash_write "), `${tpl}: the hash write lives inside image_ensure, after the verified build`);
  }
});

test("#283: image_ensure owns the build-if-needed decision — hash gate, pi drift, build, smoke, then state writes", () => {
  const lib = readFileSync(LIB, "utf8");
  assert.ok(/image_hash_compute "\$df".*\n.*cannot decide rebuild freshness/.test(lib), "a hash-compute failure must die loudly");
  const body = lib.slice(lib.indexOf("image_ensure() {"), lib.indexOf("image_ensure_skip_build() {", lib.indexOf("image_ensure() {")));
  assert.ok(lib.includes('image_up_to_date "$img" "$hashf" "$h"'), "the hash gate must compare against the caller's hash file");
  assert.ok(/pi_state_fresh "\$pistate" "\$manifest" \|\| drifted=1/.test(body), "pi drift must be detected beside the hash gate, never folded into it");
  assert.ok(body.includes('local builddf="${7-$2}"'), "the build dockerfile defaults to the hashed one, and the no-colon expansion keeps an explicitly EMPTY 7th arg empty (the interactive slice's default-context sentinel)");
  assert.ok(body.includes('image_build_maybe_forced "$img" "$force" "$builddf"'), "the build must go through the forced/plain dispatcher with the build dockerfile passed through");
  const buildAt = body.indexOf("image_build_maybe_forced");
  const hashWriteAt = body.indexOf('image_hash_write "$hashf"');
  const stateWriteAt = body.indexOf('pi_state_write "$pistate"');
  assert.ok(buildAt < hashWriteAt && hashWriteAt < stateWriteAt,
    "#153: the hash must be written after a verified build, and the pi-state manifest written last");
  const smokeSrc = readFileSync(MODULES[1], "utf8");
  assert.ok(smokeSrc.includes('declare -F "$IMAGE_SMOKE"'), "an unknown IMAGE_SMOKE battery must be refused, not silently skipped");
  assert.ok(/force=1/.test(body), "pi-state drift must force the cache-defeating path (a cached replay would keep the frozen install layer)");
});

test("#283: the four call sites delegate the decision to image_ensure with their own image shape", () => {
  const read = (p) => readFileSync(resolve(import.meta.dirname, "..", "..", "..", "..", "..", p), "utf8");
  assert.match(read("bin/lib/launcherlib.sh"),
    /image_ensure "\$IMG" "\$df" "\$epi" "\$hashf" "\$pistate" "\$REBUILD" ""/,
    "the interactive preflight must delegate verbatim, with an EMPTY build dockerfile — the default .sandcastle/ context the rendered Dockerfile's COPY paths are written for");
  assert.match(read("bin/lib/launcherlib.sh"),
    /IMAGE_SMOKE=image_smoke_afk image_ensure "\$IMG" "\$df" "\$epi" "\$hashf" "\$pistate" "\$REBUILD"/,
    "the AFK preflight must delegate and pick the shared credential-matrix smoke battery");
  for (const tpl of ["bin/lib/slice/tpl/tui.sh.tpl", "bin/lib/slice/tpl/afk.sh.tpl"]) {
    const src = read(tpl);
    assert.equal((src.match(/launcher_ensure_image /g) || []).length, 1, `${tpl} delegates the image decision exactly once`);
    assert.ok(!src.includes("image_hash_write"), `${tpl} must not write the hash itself`);
  }
  assert.match(read("bin/lib/image/interactivebuild.sh"),
    /IMAGE_SMOKE=smoke_interactive image_ensure "\$IMAGE" "\$DF" \.sandcastle\/entrypoint\.sh \.sandcastle\/\.image-build-hash \.sandcastle\/\.pi-state 0 ""/,
    "the installer must delegate (its probe battery rides IMAGE_SMOKE) with the same empty build dockerfile as the launcher");
  assert.match(read("bin/lib/slice/afkslicelib/renderbuild.sh"),
    /IMAGE_SMOKE=image_smoke_afk image_ensure "\$IMAGE_AFK" "\$AFK_DF" \.sandcastle\/entrypoint\.sh "\$HASH_FILE_AFK" "\$PISTATE_AFK" 0/,
    "the AFK slice must delegate with the same state files as the launcher");
  assert.ok(!read("bin/lib/slice/tpl/afk.sh.tpl").includes("image_build_maybe_forced"),
    "no call site may keep its own decision copy — the dispatcher is reached only through image_ensure");
  assert.ok(!read("bin/lib/slice/afkslicelib/renderbuild.sh").includes("image_build_maybe_forced"),
    "no call site may keep its own decision copy — the dispatcher is reached only through image_ensure");
});
