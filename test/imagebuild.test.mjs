// Seam: bin/lib/imagebuild.sh (#60) — the build-if-needed policy module that
// replaced four hand-copied blocks (installer AFK + interactive steps, both
// launcher heredocs). The installer sources it from bin/lib, the launchers
// source the SHIPPED copy; these tests drive the module directly through a
// bash harness with docker/npx stubs on PATH (herdrrelease.test.mjs pattern)
// — never a live docker daemon.
//
// Catches: hash-formula drift (CRITICAL — the hash covers Dockerfile bytes,
// so a formula change would force both images to rebuild on every user's
// next run), freshness-predicate regressions, build invocation shape
// (--dockerfile only when a Dockerfile is passed, tag ALWAYS explicit),
// the post-build existence check dying on a missing image, and the
// condition-context contract of image_up_to_date under set -e.
// Misses: sandcastle's build behavior itself (stubbed) and the real
// docker daemon.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";

const LIB = resolve(import.meta.dirname, "..", "bin", "lib", "imagebuild.sh");

// --- harness ----------------------------------------------------------------

function stubs(dir, { withShasum = true } = {}) {
  const bin = join(dir, "bin-stub");
  rmSync(bin, { recursive: true, force: true }); // idempotent: run() may be called repeatedly on one dir
  mkdirSync(bin, { recursive: true });
  // docker stub: logs argv, inspect exits per DOCKER_INSPECT_EXIT
  writeFileSync(
    join(bin, "docker"),
    [
      "#!/usr/bin/env bash",
      'printf \'%s\\n\' "docker $*" >> "$DOCKER_LOG"',
      'if [ "$1" = "image" ] && [ "$2" = "inspect" ]; then exit "${DOCKER_INSPECT_EXIT:-0}"; fi',
      "exit 0",
    ].join("\n"),
  );
  // npx stub: logs argv, always "succeeds" (the build happened)
  writeFileSync(join(bin, "npx"), '#!/usr/bin/env bash\nprintf \'%s\\n\' "npx $*" >> "$NPX_LOG"\nexit 0\n');
  if (withShasum) {
    // a shasum that prints a DIFFERENT digest algorithm's answer would be
    // caught by the golden test; symlink the real one for the primary path
    symlinkSync("/usr/bin/shasum", join(bin, "shasum"));
  }
  for (const b of ["bash", "cat", "awk", "sha256sum", "sed", "head"]) {
    symlinkSync(`/usr/bin/${b}`, join(bin, b));
  }
  for (const f of ["docker", "npx"]) chmodSync(join(bin, f), 0o755);
  return bin;
}

function inputs(dir) {
  writeFileSync(join(dir, "a.txt"), "alpha payload\n");
  writeFileSync(join(dir, "b.txt"), "beta payload\n");
}

// Runs the seam exactly like the launchers do: set -euo pipefail context, the
// module sourced from $LIB, the case script as the shell's last command.
function run(dir, caseScript, { withShasum = true, extraEnv = {} } = {}) {
  return spawnSync("bash", ["-euo", "pipefail", "-c", `source "$LIB" && ${caseScript}`], {
    encoding: "utf8",
    cwd: dir,
    env: {
      ...process.env,
      LIB,
      PATH: `${stubs(dir, { withShasum })}:${process.env.PATH}`,
      DOCKER_LOG: join(dir, "docker.log"),
      NPX_LOG: join(dir, "npx.log"),
      ...extraEnv,
    },
  });
}

function calls(dir, log) {
  const f = join(dir, log);
  return existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").filter(Boolean) : [];
}

// --- structural -------------------------------------------------------------

test("module exists with the five policy functions", () => {
  assert.ok(existsSync(LIB), "bin/lib/imagebuild.sh must exist");
  const src = readFileSync(LIB, "utf8");
  for (const fn of ["image_tag_from_runner()", "image_hash_compute()", "image_up_to_date()", "image_build()", "image_hash_write()"]) {
    assert.ok(src.includes(fn), `the module must define ${fn}`);
  }
  assert.match(src, /shasum -a 256/, "hash path must use shasum -a 256");
  assert.match(src, /sha256sum/, "hash fallback must use sha256sum");
});

// --- hash formula: the golden ------------------------------------------------

test("GOLDEN: image_hash_compute == sha256 over the byte-concatenation of its inputs", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    inputs(dir);
    const r = run(dir, 'image_hash_compute a.txt b.txt');
    assert.equal(r.status, 0, r.stderr);
    const expected = createHash("sha256").update("alpha payload\n").update("beta payload\n").digest("hex");
    assert.equal(r.stdout.trim(), expected, "hash formula drifted — this would force every user's images to rebuild");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("GOLDEN: the sha256sum fallback (no shasum on PATH) hashes identically", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    inputs(dir);
    const r = run(dir, 'image_hash_compute a.txt b.txt', { withShasum: false });
    assert.equal(r.status, 0, r.stderr);
    const expected = createHash("sha256").update("alpha payload\n").update("beta payload\n").digest("hex");
    assert.equal(r.stdout.trim(), expected, "fallback tool must produce the same digest (same byte stream)");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("image_hash_compute with no inputs fails loudly instead of hashing stdin", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    const r = run(dir, 'image_hash_compute || echo "failed as expected"');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /failed as expected/);
    assert.match(r.stderr, /at least one input file/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- tag parse ---------------------------------------------------------------

test("image_tag_from_runner extracts the pinned imageName", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    writeFileSync(
      join(dir, "runner.mts"),
      'const sandbox = await docker({ imageName: "sandcastle:myrepo", mounts: [] });\n',
    );
    const r = run(dir, 'image_tag_from_runner runner.mts');
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "sandcastle:myrepo");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("image_tag_from_runner prints nothing when the runner pins no imageName (caller dies on empty)", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    writeFileSync(join(dir, "runner.mts"), 'const x = await docker({ mounts: [] });\n');
    const r = run(dir, 'IMG="$(image_tag_from_runner runner.mts)"; echo "got:[$IMG]"');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /got:\[\]/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- freshness predicate -----------------------------------------------------

test("image_up_to_date: fresh only when image exists AND hash file matches", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    writeFileSync(join(dir, "hashf"), "abc123\n");
    // fresh
    let r = run(dir, 'if image_up_to_date myimg hashf abc123; then echo FRESH; else echo STALE; fi');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /FRESH/);
    // wrong hash in file
    r = run(dir, 'if image_up_to_date myimg hashf deadbeef; then echo FRESH; else echo STALE; fi');
    assert.match(r.stdout, /STALE/);
    // missing hash file
    r = run(dir, 'if image_up_to_date myimg nohashf abc123; then echo FRESH; else echo STALE; fi');
    assert.match(r.stdout, /STALE/);
    // image missing (docker stub inspect exits 1)
    r = run(dir, 'if image_up_to_date myimg hashf abc123; then echo FRESH; else echo STALE; fi', { extraEnv: { DOCKER_INSPECT_EXIT: "1" } });
    assert.match(r.stdout, /STALE/);
    assert.equal(calls(dir, "docker.log").length, 4, "each freshness check must inspect the image exactly once");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("image_up_to_date works in the launchers' if/&& idiom under set -e", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    writeFileSync(join(dir, "hashf"), "abc123\n");
    // the exact call shape from bin/afk.sh / bin/tui.sh: REBUILD gate && predicate
    const script = 'REBUILD=0; if [[ $REBUILD -eq 0 ]] && image_up_to_date myimg hashf deadbeef; then echo FRESH; else echo STALE; fi; echo "survived set -e"';
    const r = run(dir, script);
    assert.equal(r.status, 0, "a STALE verdict must not kill the launcher under set -e");
    assert.match(r.stdout, /STALE/);
    assert.match(r.stdout, /survived set -e/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- build -------------------------------------------------------------------

test("image_build passes --dockerfile + explicit --image-name for repo-root-context builds", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    const r = run(dir, 'image_build sandcastle:foo .sandcastle/Dockerfile.afk');
    assert.equal(r.status, 0, r.stderr);
    const npx = calls(dir, "npx.log");
    assert.equal(npx.length, 1, "exactly one build command");
    assert.match(npx[0], /--dockerfile \.sandcastle\/Dockerfile\.afk/);
    assert.match(npx[0], /--image-name sandcastle:foo/);
    assert.equal(calls(dir, "docker.log").length, 1, "exactly one post-build existence check");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("image_build without a Dockerfile argument uses the default .sandcastle/ context", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    const r = run(dir, 'image_build sandcastle:bar');
    assert.equal(r.status, 0, r.stderr);
    const npx = calls(dir, "npx.log");
    assert.equal(npx.length, 1);
    assert.ok(!npx[0].includes("--dockerfile"), "no --dockerfile flag for the default context");
    assert.match(npx[0], /--image-name sandcastle:bar/, "the tag must ALWAYS be explicit");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("image_build dies when the built image is missing (tag went somewhere else)", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    const r = run(dir, 'image_build sandcastle:baz', { extraEnv: { DOCKER_INSPECT_EXIT: "1" } });
    assert.equal(r.status, 1, "missing image after build must be fatal");
    assert.match(r.stderr, /ERROR: built image sandcastle:baz not found/);
    assert.equal(calls(dir, "npx.log").length, 1, "the build itself must still have run");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- hash commit ---------------------------------------------------------------

test("image_hash_write commits the hash on its own line", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    const r = run(dir, 'image_hash_write hashf abc123');
    assert.equal(r.status, 0, r.stderr);
    assert.equal(readFileSync(join(dir, "hashf"), "utf8"), "abc123\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
