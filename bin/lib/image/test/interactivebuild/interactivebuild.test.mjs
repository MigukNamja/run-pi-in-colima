import assert from "node:assert/strict";

import { test } from "node:test";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { MODULE, INSTALLER, IMAGE, EXPECTED_HASH, EXPECTED_MANIFEST, interactivebuildFixture, interactivebuildPhase, dockerCalls, npxCalls, readIf, seedHash, seedState } from "./interactivebuild-helpers.mjs";

test("#152 C4 shape: the battery lives in bin/lib/image/interactivebuild.sh behind phase_interactive_build", () => {
  const src = readFileSync(MODULE, "utf8");
  assert.match(src, /^phase_interactive_build\(\) \{/m, "the entry function must exist");
  assert.match(src, /source "\$IBUILD_DIR\/..\/statsize.sh" \|\| return 1/, "must self-source statsize.sh (stat_size for the pi-context probe)");
  assert.match(src, /source "\$IBUILD_DIR\/imagebuild\.sh" \|\| return 1/, "must self-source imagebuild.sh (hash/freshness/build/pi-state)");
  assert.match(src, /source "\$IBUILD_DIR\/..\/secretgate.sh" \|\| return 1/, "must self-source secretgate.sh (the gate a phase carries, #142)");
  for (const g of ["DF", "IMAGE", "SKIP_BUILD", "NPM_EXTENSIONS", "LOOSE_EXTENSIONS", "PI_CONFIG_FILES", "ENV_FILE"]) {
    assert.ok(src.includes(g), `the header must document the config global ${g}`);
  }
  assert.ok(src.includes(".sandcastle/.image-build-hash") && src.includes(".sandcastle/.pi-state"), "the header must document the artifacts written");
  assert.ok(src.includes('secret_literal_gate "$DF" .sandcastle/tui.mts'), "the interactive secret-literal gate call site moved with the battery");
  assert.ok(src.includes("docker run --rm --entrypoint sh"), "the smoke probes live in the module");
  assert.ok(src.includes("docker run --rm --entrypoint pi"), "the pi probes live in the module");
});

test("#152 C4 shape: the installer dispatches and keeps only the banner", () => {
  const src = readFileSync(INSTALLER, "utf8");
  assert.match(src, /^source "\$SCRIPT_DIR\/lib\/image\/interactivebuild\.sh"$/m, "installer must source bin/lib/image/interactivebuild.sh");
  assert.match(src, /^errtrap_phase "image build \+ smoke"$/m, "the battery must stay a named errtrap phase (#160)");
  assert.match(src, /^phase_interactive_build$/m, "the installer keeps only the dispatch");
  assert.ok(!src.includes('secret_literal_gate "$DF"'), "the interactive gate call site must be gone from the installer (moved to the module)");
  assert.ok(!src.includes("docker run --rm --entrypoint pi"), "the in-image probes must be gone from the installer");
  assert.ok(
    !src.includes("build + smoke battery and done banner stay installer-side"),
    "the stale boundary claim must be gone — the battery moved (#152 C4)",
  );
});

test("pi-state drift forces the cache-defeating rebuild before the build (#153)", () => {
  const repo = interactivebuildFixture();
  try {
    seedHash(repo, "stale-not-the-hash\n");
    seedState(repo, "pi-core 0.0.0\n");
    const r = interactivebuildPhase(repo);
    assert.equal(r.status, 0, `phase failed: ${r.stderr}`);
    const dc = dockerCalls(repo);
    assert.match(r.stdout, /Host pi state changed since the last build — forcing a cache-defeating rebuild \(#153\)/);
    assert.equal(dc.length, 17, `forced path docker calls:\n${dc.join("\n")}`);
    assert.match(dc[0], /^docker image inspect sandcastle:c4fixture$/, "1. freshness inspect (hash stale)");
    assert.match(dc[1], /^docker image inspect --format/, "2. old image ID");
    assert.match(dc[2], /^docker rmi -f /, "3. cache defeat: rmi -f");
    assert.match(dc[3], /^docker builder prune -f/, "4. cache defeat: builder prune");
    assert.match(dc[4], /^docker image inspect sandcastle:c4fixture$/, "5. post-build existence");
    assert.match(dc[5], /^docker image inspect --format/, "6. new image ID");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("the forced rebuild builds once and re-commits the hash and the pi state (#153)", () => {
  const repo = interactivebuildFixture();
  try {
    seedHash(repo, "stale-not-the-hash\n");
    seedState(repo, "pi-core 0.0.0\n");
    const r = interactivebuildPhase(repo);
    assert.equal(r.status, 0, `phase failed: ${r.stderr}`);
    assert.equal(npxCalls(repo).length, 1, `exactly one build on the forced path, saw ${npxCalls(repo).length}`);
    assert.equal(readIf(join(repo, ".sandcastle", ".image-build-hash")), EXPECTED_HASH + "\n", `hash written after the forced rebuild verified, saw ${readIf(join(repo, ".sandcastle", ".image-build-hash"))}`);
    assert.equal(readIf(join(repo, ".sandcastle", ".pi-state")), EXPECTED_MANIFEST + "\n", `state re-committed after the forced rebuild, saw ${readIf(join(repo, ".sandcastle", ".pi-state"))}`);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("the interactive secret gate runs BEFORE any build or probe (moved call site order)", () => {
  const repo = interactivebuildFixture();
  try {
    writeFileSync(join(repo, ".sandcastle", "tui.mts"), "const key = 'sk-0123456789abcdef';\n");
    const r = interactivebuildPhase(repo);
    assert.equal(r.status, 9, "the gate's die must be the exit");
    assert.match(r.stderr, /SECRET LITERAL detected in \.sandcastle\/tui\.mts/);
    assert.deepEqual(dockerCalls(repo), [], "no docker call may precede the gate");
    assert.deepEqual(npxCalls(repo), [], "no build may precede the gate");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("#150 shape carried over: the pi-list probe captures its path via mktemp with the TMPDIR fallback", () => {
  const src = readFileSync(MODULE, "utf8");
  assert.ok(
    src.includes('pi_list_out="$(mktemp "${TMPDIR:-/tmp}/init-pi-list.XXXXXX")" || die "mktemp failed — cannot probe the image. Check TMPDIR and disk space, then re-run bin/init-repo.sh."'),
    "the probe must capture its output path once via mktemp with the || die guard (#150)",
  );
  const hits = [...src.matchAll(/>\s*\/tmp\/\S*\$\$/g)];
  assert.deepEqual(hits, [], "no PID-suffixed /tmp redirect may exist in the module (#150 class guard)");
});
