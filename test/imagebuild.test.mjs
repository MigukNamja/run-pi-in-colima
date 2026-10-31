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
// the post-build existence check dying on a missing image, the condition-
// context contract of image_up_to_date under set -e, and the forced-rebuild
// path (issue #153): cache defeat MUST run rmi -f + builder prune -f before
// the build, and an unchanged image ID (a cache replay) must die with the
// pinned-container remedy instead of passing a no-op off as a rebuild.
// Misses: sandcastle's build behavior itself (stubbed) and the real
// docker daemon — the stubs prove call order and branch behavior, not
// docker semantics; the host re-run is the load-bearing validation.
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
  // docker stub: logs argv, inspect exits per DOCKER_INSPECT_EXIT; inspect
  // echoes one line per call from DOCKER_INSPECT_IDFILE (consumed in order —
  // the forced path inspects three times: pre-ID, existence, post-ID, so a
  // sequence of [old, x, new] pins old→new across the build); rmi/builder
  // prune honor DOCKER_RMI_EXIT / DOCKER_PRUNE_EXIT for failure tolerance.
  writeFileSync(
    join(bin, "docker"),
    [
      "#!/usr/bin/env bash",
      'printf \'%s\\n\' "docker $*" >> "$DOCKER_LOG"',
      'if [ "$1" = "image" ] && [ "$2" = "inspect" ]; then',
      '  if [ -n "${DOCKER_INSPECT_IDFILE:-}" ] && [ -s "$DOCKER_INSPECT_IDFILE" ]; then',
      '    sed -n "1p" "$DOCKER_INSPECT_IDFILE"',
      '    sed -i "1d" "$DOCKER_INSPECT_IDFILE"',
      "  fi",
      '  exit "${DOCKER_INSPECT_EXIT:-0}"',
      "fi",
      'if [ "$1" = "rmi" ] && [ -n "${DOCKER_RMI_EXIT:-}" ]; then exit "$DOCKER_RMI_EXIT"; fi',
      'if [ "$1" = "builder" ] && [ -n "${DOCKER_PRUNE_EXIT:-}" ]; then exit "$DOCKER_PRUNE_EXIT"; fi',
      "exit 0",
    ].join("\n"),
  );
  // npx stub: logs argv, always "succeeds" (the build happened)
  writeFileSync(join(bin, "npx"), '#!/usr/bin/env bash\nprintf \'%s\\n\' "npx $*" >> "$NPX_LOG"\nexit 0\n');
  // pi stub: the pi_state_manifest probes read `pi --version`; deterministic
  // via PI_VERSION, fails via PI_FAIL (the graceful-absent path).
  writeFileSync(
    join(bin, "pi"),
    [
      '#!/usr/bin/env bash',
      'if [ -n "${PI_FAIL:-}" ]; then exit 1; fi',
      'printf \'%s\\n\' "${PI_VERSION:-1.2.3}"',
    ].join("\n"),
  );
  if (withShasum) {
    // a shasum that prints a DIFFERENT digest algorithm's answer would be
    // caught by the golden test; symlink the real one for the primary path
    symlinkSync("/usr/bin/shasum", join(bin, "shasum"));
  }
  for (const b of ["bash", "cat", "awk", "sha256sum", "sed", "head"]) {
    symlinkSync(`/usr/bin/${b}`, join(bin, b));
  }
  for (const f of ["docker", "npx", "pi"]) chmodSync(join(bin, f), 0o755);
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

test("module exists with the policy functions", () => {
  assert.ok(existsSync(LIB), "bin/lib/imagebuild.sh must exist");
  const src = readFileSync(LIB, "utf8");
  for (const fn of ["image_tag_from_runner()", "image_hash_compute()", "image_up_to_date()", "image_build()", "image_cache_defeat()", "image_build_forced()", "image_build_maybe_forced()", "image_hash_write()", "pi_state_packages()", "pi_state_manifest()", "pi_state_fresh()", "pi_state_write()", "pi_state_diff()"]) {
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

// --- forced rebuild: cache defeat + ID verification (issue #153) -------------

function idSequence(dir, ids) {
  writeFileSync(join(dir, "ids"), ids.join("\n") + "\n");
  return { DOCKER_INSPECT_IDFILE: join(dir, "ids") };
}

test("image_cache_defeat runs rmi -f then builder prune -f, tolerating both failing", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    const r = run(dir, "image_cache_defeat sandcastle:forced", { extraEnv: { DOCKER_RMI_EXIT: "1", DOCKER_PRUNE_EXIT: "1" } });
    assert.equal(r.status, 0, "both levers are best-effort — failure must not abort");
    assert.deepEqual(calls(dir, "docker.log"), [
      "docker rmi -f sandcastle:forced",
      "docker builder prune -f",
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("image_build_forced: defeat precedes the build, ID change passes — call order pinned", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    const env = idSequence(dir, ["sha256:old", "x", "sha256:new"]);
    const r = run(dir, "image_build_forced sandcastle:forced", { extraEnv: env });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(calls(dir, "docker.log"), [
      "docker image inspect --format {{.Id}} sandcastle:forced", // pre-build ID
      "docker rmi -f sandcastle:forced",                          // defeat: unpin
      "docker builder prune -f",                                  // defeat: clear
      "docker image inspect sandcastle:forced",                   // image_build existence check
      "docker image inspect --format {{.Id}} sandcastle:forced", // post-build ID
    ]);
    const npx = calls(dir, "npx.log");
    assert.equal(npx.length, 1, "exactly one build, through the shared sandcastle path");
    assert.match(npx[0], /--image-name sandcastle:forced/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("image_build_forced forwards the Dockerfile argument (AFK path)", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    const env = idSequence(dir, ["sha256:old", "x", "sha256:new"]);
    const r = run(dir, "image_build_forced sandcastle:afk .sandcastle/Dockerfile.afk", { extraEnv: env });
    assert.equal(r.status, 0, r.stderr);
    const npx = calls(dir, "npx.log");
    assert.equal(npx.length, 1);
    assert.match(npx[0], /--dockerfile \.sandcastle\/Dockerfile\.afk/);
    assert.match(npx[0], /--image-name sandcastle:afk/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("image_build_forced dies on an unchanged ID (cache replay) with the pinned-container remedy", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    const env = idSequence(dir, ["sha256:same", "x", "sha256:same"]);
    const r = run(dir, "image_build_forced sandcastle:forced", { extraEnv: env });
    assert.equal(r.status, 1, "a replay must not pass for a rebuild");
    assert.match(r.stderr, /replays cached layers/);
    assert.match(r.stderr, /sha256:same/);
    assert.match(r.stderr, /ancestor=sandcastle:forced/, "the remedy must name the exact inspect command");
    assert.equal(calls(dir, "npx.log").length, 1, "the build itself still ran");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("image_build_forced: first build (no pre-existing image) skips the ID comparison but still defeats the cache", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    const r = run(dir, "image_build_forced sandcastle:fresh", { extraEnv: { DOCKER_INSPECT_EXIT: "1" } });
    assert.equal(r.status, 1, "image_build's existence check still dies on a missing image");
    assert.match(r.stderr, /not found/);
    assert.doesNotMatch(r.stderr, /replays cached layers/, "no pre-build image → no ID comparison to fail");
    const log = calls(dir, "docker.log");
    assert.ok(log.some((l) => l.startsWith("docker rmi -f sandcastle:fresh")), "defeat runs even when the tag is absent (a BuildKit store survives a manual rmi)");
    assert.ok(log.some((l) => l === "docker builder prune -f"));
    assert.equal(calls(dir, "npx.log").length, 1, "the build was still attempted");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("image_build_maybe_forced dispatches: FORCE=1 → forced path; FORCE=0 → plain build", () => {
  let dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    // FORCE=1 (human --rebuild or pi-state drift, #153): the defeat MUST run
    // before the build
    const env = idSequence(dir, ["sha256:old", "x", "sha256:new"]);
    let r = run(dir, 'image_build_maybe_forced sandcastle:m1 1', { extraEnv: env });
    assert.equal(r.status, 0, r.stderr);
    const forced = calls(dir, "docker.log");
    assert.ok(forced.some((l) => l === "docker rmi -f sandcastle:m1"), "forced path must rmi");
    assert.ok(forced.some((l) => l === "docker builder prune -f"), "forced path must prune");
    assert.equal(calls(dir, "npx.log").length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    // FORCE=0: plain build — no rmi, no prune, no ID inspects
    const r = run(dir, 'image_build_maybe_forced sandcastle:m0 0');
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(calls(dir, "docker.log"), ["docker image inspect sandcastle:m0"]);
    assert.equal(calls(dir, "npx.log").length, 1);
    assert.match(calls(dir, "npx.log")[0], /--image-name sandcastle:m0/);
    assert.ok(!calls(dir, "npx.log")[0].includes("--dockerfile"), "no --dockerfile for the default context");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("image_build_maybe_forced forwards the Dockerfile argument on both paths", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    const r = run(dir, 'image_build_maybe_forced sandcastle:afk 0 .sandcastle/Dockerfile.afk');
    assert.equal(r.status, 0, r.stderr);
    assert.match(calls(dir, "npx.log")[0], /--dockerfile \.sandcastle\/Dockerfile\.afk/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("launchers write the hash only AFTER the (possibly forced) build call — no-op rebuilds never count fresh", () => {
  for (const tpl of ["bin/lib/tpl/tui.sh.tpl", "bin/lib/tpl/afk.sh.tpl"]) {
    const src = readFileSync(tpl, "utf8");
    const build = src.indexOf("image_build_maybe_forced ");
    const write = src.indexOf("image_hash_write ");
    assert.ok(build !== -1, `${tpl} must call image_build_maybe_forced`);
    assert.ok(write !== -1, `${tpl} must call image_hash_write`);
    assert.ok(write > build, `${tpl}: image_hash_write must come after the build (ADR-0007: hash only after a verified build)`);
    assert.equal(src.split("image_hash_write ").length - 1, 1, `${tpl}: exactly one hash write`);
  }
});

// --- pi-state freshness gate (#153) ------------------------------------------

const BAKED = [
  "@juicesharp/rpiv-ask-user-question",
  "@shuhaowu/pi-tps-report",
  "pi-advisor-flow",
  "pi-agentsmd",
  "pi-context-tools",
  "pi-web-access",
  "pi-web-fetch",
];

// A Dockerfile shaped exactly like the render of the interactive template's
// `pi install` loop (with and without the loop, for the AFK scoping).
const DF_WITH_PKGS = 'FROM x\nRUN cd /home/agent && for p in "@a/scope" "pi-two" "pi-web-access"  ; do pi install "npm:$p" --no-approve || exit 1; done\n';
const DF_AFK = "FROM node:22-bookworm\n";

function writePkg(home, name, json) {
  mkdirSync(join(home, ".pi", "agent", "npm", "node_modules", name), { recursive: true });
  writeFileSync(join(home, ".pi", "agent", "npm", "node_modules", name, "package.json"), json);
}

test("pi_state_packages parses the rendered pi-install loop; empty for the package-less AFK Dockerfile", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    writeFileSync(join(dir, "Dockerfile"), DF_WITH_PKGS);
    writeFileSync(join(dir, "Dockerfile.afk"), DF_AFK);
    const r = run(dir, 'pi_state_packages Dockerfile');
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.stdout.trim().split("\n"), ["@a/scope", "pi-two", "pi-web-access"]);
    const afk = run(dir, 'pi_state_packages Dockerfile.afk');
    assert.equal(afk.status, 0, afk.stderr);
    assert.equal(afk.stdout, "", "the AFK image bakes no pi-packages — the manifest scopes itself to pi-core");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pi_state_packages parses the committed template's render — template drift must surface here", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  const df = resolve(import.meta.dirname, "..", ".sandcastle", "Dockerfile");
  // ADR-0010: the rendered Dockerfile is an untracked derived artifact — a
  // clean checkout (CI) has none, so the tripwire cannot depend on the live
  // file. It therefore pins the parser to a render of the COMMITTED template
  // (the audit source) through synthetic pins; the provisioned copy, when
  // present, must parse to the same shape.
  const tpl = resolve(import.meta.dirname, "..", "bin", "lib", "tpl", "Dockerfile.tpl");
  const rendered = join(dir, "rendered-from-tpl");
  const synList = BAKED.map((p) => `"${p}@9.9.9"`).join(" ") + " ";
  const rr = spawnSync(
    "bash",
    ["-c", [
      "set -euo pipefail",
      `source ${JSON.stringify(resolve(import.meta.dirname, "..", "bin", "lib", "render.sh"))}`,
      `source ${JSON.stringify(resolve(import.meta.dirname, "..", "bin", "lib", "pimirror.sh"))}`,
      `render_template ${JSON.stringify(rendered)} ${JSON.stringify(tpl)} "NPM_EXTENSIONS=${synList}" "PI_CLI_PKG=@earendil-works/pi-coding-agent@9.9.9"`,
      `pimirror_stamp_append ${JSON.stringify(rendered)} Dockerfile.tpl "$PIMIRROR_TPL_SHA_DOCKERFILE"`,
    ].join("\n")],
    { encoding: "utf8" },
  );
  assert.equal(rr.status, 0, `template render failed: ${rr.stderr}`);
  try {
    const r = run(dir, `pi_state_packages '${rendered}'`);
    assert.equal(r.status, 0, r.stderr);
    // ADR-0010: the render is a PINNED artifact — the tokens carry the
    // synthetic versions. The tripwire asserts the SHAPE (names + order, same
    // version-stripping rule as pimirror_decorate_list), not any host state.
    const names = r.stdout.trim().split("\n").map((t) => {
      assert.match(t, /^[@A-Za-z0-9/._-]+(@[0-9][0-9A-Za-z.+-]*)?$/, `unexpected install token: ${t}`);
      return t.replace(/@[0-9][0-9A-Za-z.+-]*$/, "");
    });
    assert.deepEqual(
      names,
      BAKED,
      "the parse is pinned to the committed template's render — if the template's pi-install line shape changes, this test is the tripwire (else drift detection goes silently blind)",
    );
    // The provisioned copy: absence on a fresh clone is the expected
    // post-ADR-0010 state (asserted fact); presence must parse to the same
    // shape. The assumption is bidirectional: if the rendered Dockerfile ever
    // becomes tracked again, CI's clean checkout gains the file and this live
    // branch reactivates automatically — the absence branch is not a blind
    // spot, it is the fresh-clone contract.
    if (existsSync(df)) {
      const lr = run(dir, `pi_state_packages '${df}'`);
      assert.equal(lr.status, 0, lr.stderr);
      const live = lr.stdout.trim().split("\n").map((t) => t.replace(/@[0-9][0-9A-Za-z.+-]*$/, ""));
      assert.deepEqual(live, BAKED, "the provisioned Dockerfile's package list diverged from the template");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pi_state_manifest: pi-core version + per-package versions (pretty and compact package.json, absent fallbacks)", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  const home = join(dir, "home");
  try {
    writeFileSync(join(dir, "Dockerfile"), DF_WITH_PKGS);
    writePkg(home, "pi-two", '{\n  "name": "pi-two",\n  "version": "2.0.1",\n  "description": "pretty (npm-written) shape"\n}\n');
    writePkg(home, "pi-web-access", '{"name":"pi-web-access","version":"1.4.2"}'); // compact hand-edited shape
    // @a/scope deliberately missing from the host → absent
    const r = run(dir, 'pi_state_manifest Dockerfile', { extraEnv: { HOME: home, PI_VERSION: "1.2.3" } });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(
      r.stdout.trim().split("\n"),
      [
        "pi-core 1.2.3",
        "pkg @a/scope absent",
        "pkg pi-two 2.0.1",
        "pkg pi-web-access 1.4.2",
      ],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pi_state_manifest degrades, never fails: no pi on PATH → pi-core absent; empty package list → pi-core line only", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    writeFileSync(join(dir, "Dockerfile.afk"), DF_AFK);
    const noPi = run(dir, 'pi_state_manifest Dockerfile.afk', { extraEnv: { PI_FAIL: "1" } });
    assert.equal(noPi.status, 0, noPi.stderr);
    assert.equal(noPi.stdout, "pi-core absent\n", "a host without pi yields a stable manifest that differs only when pi appears");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const DF_WITH_PINNED_PKGS = (list) => `FROM x\nRUN cd /home/agent && for p in ${list} ; do pi install "npm:\$p" --no-approve || exit 1; done\n`;

test("pi_state_manifest resolves the PINNED tokens (the rendered norm) — version stripped before the host lookup, bare name recorded (#232)", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  const home = join(dir, "home");
  try {
    writePkg(home, "@a/scope", '{"name":"@a/scope","version":"1.0.4"}');
    writePkg(home, "pi-two", '{\n  "name": "pi-two",\n  "version": "2.0.1",\n  "description": "pretty (npm-written) shape"\n}\n');
    writePkg(home, "pi-web-access", '{"name":"pi-web-access","version":"1.4.2"}');
    // The REAL pinned path: the bare list is re-pinned by the pin module
    // (the same decorate call the launchers' re-render uses) and rendered
    // into the install loop — the bytes every provisioned repo actually
    // carries (ADR-0010). The pre-#232 lookup appended the whole pinned
    // token into the node_modules path (node_modules/<name@version>) and
    // every package recorded `absent` forever.
    const listArg = `'"@a/scope" "pi-two" "pi-web-access" '`; // shell-quoted arg: '"@a/scope" "pi-two" "pi-web-access" '
    const list = run(dir, `pimirror_decorate_list ${listArg}`, { extraEnv: { HOME: home } });
    assert.equal(list.status, 0, list.stderr);
    const pinned = list.stdout.replace(/\n$/, ""); // real renderers embed it via command substitution — newline consumed, trailing space kept
    assert.equal(pinned, '"@a/scope@1.0.4" "pi-two@2.0.1" "pi-web-access@1.4.2" ', "the decorate path pins all three from the host installs (scope's leading @ survives)");
    writeFileSync(join(dir, "Dockerfile"), DF_WITH_PINNED_PKGS(pinned));
    const r = run(dir, 'pi_state_manifest Dockerfile', { extraEnv: { HOME: home, PI_VERSION: "1.2.3" } });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(
      r.stdout.trim().split("\n"),
      [
        "pi-core 1.2.3",
        "pkg @a/scope 1.0.4",
        "pkg pi-two 2.0.1",
        "pkg pi-web-access 1.4.2",
      ],
      "pinned tokens must resolve to the host's installed versions under their BARE names — node_modules/<name@version> never exists, so the manifest recorded `absent` forever (#232)",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pi_state_manifest's version column is the HOST's install keyed by the bare name — never the pin text, never 'absent' while an install exists (#232)", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  const home = join(dir, "home");
  try {
    // Stale pin bytes (a pre-re-pin Dockerfile, or a render raced by a host
    // update): the manifest still reports the host's CURRENT version — that
    // mismatch is exactly the second-layer drift signal coming alive.
    writeFileSync(join(dir, "Dockerfile"), DF_WITH_PINNED_PKGS('"pi-two@2.0.1" "pi-gone@9.9.9" '));
    writePkg(home, "pi-two", '{"name":"pi-two","version":"2.0.9"}');
    // pi-gone: pinned in the Dockerfile but NOT installed on the host → the
    // stable `absent` degrade (the same policy as before, now reachable).
    const r = run(dir, 'pi_state_manifest Dockerfile', { extraEnv: { HOME: home, PI_VERSION: "1.2.3" } });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(
      r.stdout.trim().split("\n"),
      ["pi-core 1.2.3", "pkg pi-two 2.0.9", "pkg pi-gone absent"],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pi_state_fresh / pi_state_write round-trip; a missing state file is NEVER fresh; set -e-safe in conditions", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    let r = run(dir, 'pi_state_fresh .state "m1" && echo FRESH || echo NOT-FRESH');
    assert.equal(r.stdout.trim(), "NOT-FRESH", "missing state file → unknown baked state → forced rebuild (pre-#153 images refresh on first launch)");
    r = run(dir, 'pi_state_write .state "m1" && pi_state_fresh .state "m1" && echo FRESH || echo NOT-FRESH');
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "FRESH");
    r = run(dir, 'pi_state_fresh .state "m2" && echo FRESH || echo NOT-FRESH; echo survived');
    assert.equal(r.stdout.trim(), "NOT-FRESH\nsurvived", "condition-context contract, like image_up_to_date");
    assert.equal(readFileSync(join(dir, ".state"), "utf8"), "m1\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pi_state_diff renders the drift and never fails (diff's differences-exit is swallowed)", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    let r = run(dir, 'pi_state_write .state "pi-core 1.2.3" && pi_state_diff .state "pi-core 9.9.9"');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /pi-core 1\.2\.3/, "old state on the left");
    assert.match(r.stdout, /pi-core 9\.9\.9/, "host state on the right");
    r = run(dir, 'pi_state_diff .missing "pi-core 1.2.3"');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /pi-core 1\.2\.3/, "missing state file → show the full manifest (first launch after the gate shipped)");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#153: both launcher templates gate the build on hash-fresh AND pi-state-fresh, force on drift, and write the state only after the build", () => {
  for (const [tpl, state] of [["bin/lib/tpl/tui.sh.tpl", ".pi-state"], ["bin/lib/tpl/afk.sh.tpl", ".pi-state-afk"]]) {
    const src = readFileSync(tpl, "utf8");
    assert.ok(src.includes(`PISTATE=.sandcastle/${state}`), `${tpl} must pin its state file (${state})`);
    assert.match(
      src,
      /pi_state_fresh "\$PISTATE" "\$MANIFEST" \|\| PI_DRIFTED=1/,
      `${tpl} must flag drift before the gate (set -e-safe idiom)`,
    );
    assert.match(
      src,
      /if \[\[ \$REBUILD -eq 0 \]\] && image_up_to_date "\$IMG" "\$HASHF" "\$H" && pi_state_fresh "\$PISTATE" "\$MANIFEST"; then/,
      `${tpl}: freshness = hash AND pi-state`,
    );
    const drift = src.indexOf('[[ "$PI_DRIFTED" -eq 1 ]]');
    const force1 = src.indexOf("FORCE=1");
    assert.ok(drift !== -1 && force1 !== -1 && force1 > drift, `${tpl}: pi-state drift must force the cache-defeating path (a cached replay would keep the frozen install layer)`);
    assert.match(src, /FORCE="\$REBUILD"/, `${tpl} must default FORCE to the human's --rebuild`);
    assert.ok(src.includes('pi_state_diff "$PISTATE"'), `${tpl} must show what drifted`);
    const build = src.indexOf("image_build_maybe_forced ");
    const stateWrite = src.indexOf("pi_state_write ");
    assert.ok(build !== -1 && stateWrite > build, `${tpl}: pi_state_write must come after the build (a failed build never counts the state fresh)`);
  }
});

test("#153: the install-time gates share the same rule — record state only after hash", () => {
  // #152 C4: the interactive gate moved (byte-verbatim) into the interactive
  // build phase module; the AFK one stays in its own module.
  for (const [file, state] of [["bin/lib/interactivebuild.sh", ".pi-state"], ["bin/lib/afkslice.sh", ".pi-state-afk"]]) {
    const src = readFileSync(file, "utf8");
    assert.ok(src.includes(`.sandcastle/${state}`), `${file} must record the ${state} state file`);
    assert.ok(src.includes("pi_state_fresh "), `${file} must gate on pi-state freshness`);
    const hashWrite = src.indexOf("image_hash_write ");
    const stateWrite = src.indexOf("pi_state_write ");
    assert.ok(hashWrite !== -1 && stateWrite > hashWrite, `${file}: pi_state_write must come after the hash write`);
  }
});

test("#153: the pi-state files are launch-side state — never a hash input, never an image input (ADR-0007 preserved)", () => {
  const lib = readFileSync("bin/lib/imagebuild.sh", "utf8");
  const computeBody = lib.slice(lib.indexOf("image_hash_compute()"), lib.indexOf("image_up_to_date()"));
  assert.ok(!computeBody.includes("pi-state"), "the hash formula must not cover the pi-state files (the hash keeps matching what older provisions hashed)");
  for (const [f, lines] of [
    [".dockerignore", [".sandcastle/.pi-state", ".sandcastle/.pi-state-afk"]],
    [".sandcastle/.dockerignore", [".pi-state", ".pi-state-afk"]],
    [".sandcastle/.gitignore", [".pi-state", ".pi-state-afk"]],
  ]) {
    const have = readFileSync(f, "utf8").split("\n");
    for (const want of lines) {
      assert.ok(have.includes(want), `${f} must ignore ${want} (machine-local build state — regenerated, never a git/context object)`);
    }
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
