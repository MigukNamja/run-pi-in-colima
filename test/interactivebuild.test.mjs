// Seam: bin/lib/interactivebuild.sh (#152 phase C4) — the installer's
// interactive build + smoke battery (the last big inline block of the
// installer split): the interactive secret-literal gate call site (spec §8)
// plus everything from the build-if-needed decision (hash + pi-state
// freshness, #60/#153) through the in-image smoke probes and the
// hash/state commit, behind ONE entry function:
//
//   phase_interactive_build        (zero args, installer-private)
//
// Config globals in (pk_parse style, documented in the module header):
// DF, IMAGE, SKIP_BUILD, NPM_EXTENSIONS, LOOSE_EXTENSIONS, PI_CONFIG_FILES,
// ENV_FILE. Artifacts written: .sandcastle/.image-build-hash and
// .sandcastle/.pi-state — ONLY after a fully verified build (a failed probe
// must die before the hash write, so the next run retries). Host helpers
// consumed, NOT defined here: die, info, warn (the caller provides them, as
// everywhere in bin/lib).
//
// Offline proof: docker/npx/pi are stubbed on PATH (imagebuild.test.mjs
// pattern) — the stubs prove call order and branch behavior, never docker
// semantics; the hash formula and freshness predicates are already
// interface-tested in test/imagebuild.test.mjs, so this suite pins the
// BATTERY: skip decisions, probe order, forced-rebuild trigger, and the
// write-after-verify discipline. The TDD arc: this suite was written FIRST
// and was red until the phase landed (the shape test below is that proof).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";

const ROOT = resolve(import.meta.dirname, "..");
const MODULE = resolve(ROOT, "bin", "lib", "interactivebuild.sh");
const INSTALLER = resolve(ROOT, "bin", "init-repo.sh");

const IMAGE = "sandcastle:c4fixture";

// The rendered Dockerfile's pi-install loop line — the anchor pi_state_
// packages parses (the real render comes from bin/lib/tpl/Dockerfile.tpl;
// the parse itself is pinned there by test/imagebuild.test.mjs).
const DF_LOOP = 'RUN cd /home/agent && for p in pkg-a pkg-b ; do pi install "npm:$p" --no-approve || exit 1; done';
const DF_BYTES = Buffer.from(`FROM node:22-bookworm\n${DF_LOOP}\nCMD ["sleep", "infinity"]\n`);
const EP_BYTES = Buffer.from("#!/bin/sh\nexec sleep infinity\n");

// Deterministic expectations: the hash over HASH_INPUTS=("$DF"
// .sandcastle/entrypoint.sh) in that order (cat f1 f2 | shasum -a 256), and
// the manifest from the pi stub (1.2.3) + the fixture package.json (pkg-a
// 9.9.9; pkg-b absent — no package.json).
const EXPECTED_HASH = createHash("sha256").update(DF_BYTES).update(EP_BYTES).digest("hex");
const EXPECTED_MANIFEST = "pi-core 1.2.3\npkg pkg-a 9.9.9\npkg pkg-b absent";

// --- fixtures -----------------------------------------------------------------

function fixtureRepo() {
  const dir = mkdtempSync(join(tmpdir(), "ibuild-"));
  mkdirSync(join(dir, ".sandcastle"), { recursive: true });
  writeFileSync(join(dir, ".sandcastle", "Dockerfile"), DF_BYTES);
  writeFileSync(join(dir, ".sandcastle", "entrypoint.sh"), EP_BYTES);
  writeFileSync(join(dir, ".sandcastle", "tui.mts"), "export const config = { model: 'x' };\n");
  mkdirSync(join(dir, "stub"), { recursive: true });
  mkdirSync(join(dir, ".tmp"), { recursive: true });
  // docker stub: logs every call; image inspect exits 0 (the image "exists");
  // run exits 1 only when an argument contains $DOCKER_RUN_FAIL (substring
  // match — the -c probe scripts are single args), so a test can kill exactly
  // one probe ("npm/node_modules" = the extensions probe, "list" = the pi-list
  // probe; the -e env args use UPPERCASE _LIST names, so "list" is unambiguous).
  writeFileSync(
    join(dir, "stub", "docker"),
    [
      "#!/usr/bin/env bash",
      'line="docker $*"; printf \'%s\\n\' "${line//$\'\\n\'/ }" >> "$DOCKER_LOG"',
      'if [ "$1" = "image" ] && [ "$2" = "inspect" ]; then exit 0; fi',
      // #225: the stop-path probe's State.ExitCode read — the stub container
      // "trapped cleanly" (exit 0); a real SIGKILL would report 137.
      'if [ "$1" = "inspect" ] && [ "$2" = "--format={{.State.ExitCode}}" ]; then printf "0\\n"; exit 0; fi',
      'if [ "$1" = "run" ] && [ -n "${DOCKER_RUN_FAIL:-}" ]; then',
      '  for a in "$@"; do case "$a" in *"$DOCKER_RUN_FAIL"*) exit 1 ;; esac; done',
      "fi",
      "exit 0",
    ].join("\n"),
  );
  // npx stub: the sandcastle build "happened"
  writeFileSync(join(dir, "stub", "npx"), '#!/usr/bin/env bash\nprintf \'%s\\n\' "npx $*" >> "$NPX_LOG"\nexit 0\n');
  // pi stub: host-side pi_state_manifest probes `pi --version` only (the
  // in-image probes go through the docker stub).
  writeFileSync(
    join(dir, "stub", "pi"),
    '#!/usr/bin/env bash\nif [ -n "${PI_FAIL:-}" ]; then exit 1; fi\nprintf \'%s\\n\' "${PI_VERSION:-1.2.3}"\n',
  );
  for (const b of ["docker", "npx", "pi"]) chmodSync(join(dir, "stub", b), 0o755);
  return dir;
}

function fixtureHome() {
  const dir = mkdtempSync(join(tmpdir(), "ibuild-home-"));
  mkdirSync(join(dir, ".pi", "agent", "npm", "node_modules", "pkg-a"), { recursive: true });
  writeFileSync(join(dir, ".pi", "agent", "APPEND_SYSTEM.md"), "system notes\n");
  writeFileSync(join(dir, ".pi", "agent", "AGENTS.md"), "agent rules\n");
  writeFileSync(join(dir, ".pi", "agent", "npm", "node_modules", "pkg-a", "package.json"), '{"name":"pkg-a","version":"9.9.9"}\n');
  return dir;
}

// Runs phase_interactive_build the way the installer does: set -euo pipefail,
// host helpers from the caller, config globals set, the module sourced (it
// self-sources imagebuild/secretgate/statsize — the harness deliberately does
// NOT pre-source them). cwd = the fixture repo; HOME and TMPDIR are sandboxed.
// globals: { skipBuild } overrides the SKIP_BUILD config global in the script
// itself (an env var would be clobbered by the script's own assignment).
function runPhase(repoDir, { env = {}, globals = {} } = {}) {
  const home = fixtureHome();
  const script = [
    "set -euo pipefail",
    `cd ${JSON.stringify(repoDir)}`,
    'die() { printf \'%s\\n\' "ERROR: $*" >&2; exit 9; }',
    'info() { printf \'==> %s\\n\' "$*"; }',
    'warn() { printf \'WARN: %s\\n\' "$*" >&2; }',
    "DF=.sandcastle/Dockerfile",
    `IMAGE=${JSON.stringify(IMAGE)}`,
    "ENV_FILE=.env",
    `SKIP_BUILD=${globals.skipBuild ?? 0}`,
    "NPM_EXTENSIONS=(pkg-a pkg-b)",
    "LOOSE_EXTENSIONS=(ext.js)",
    "PI_CONFIG_FILES=(APPEND_SYSTEM.md AGENTS.md)",
    `source ${JSON.stringify(MODULE)}`,
    "phase_interactive_build",
  ].join("\n");
  try {
    return spawnSync("bash", ["-c", script], {
      encoding: "utf8",
      cwd: repoDir,
      env: {
        ...process.env,
        HOME: home,
        TMPDIR: join(repoDir, ".tmp"),
        PATH: `${join(repoDir, "stub")}:${process.env.PATH}`,
        DOCKER_LOG: join(repoDir, "docker.log"),
        NPX_LOG: join(repoDir, "npx.log"),
        ...env,
      },
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

const dockerCalls = (repoDir) =>
  existsSync(join(repoDir, "docker.log")) ? readFileSync(join(repoDir, "docker.log"), "utf8").trim().split("\n").filter(Boolean) : [];
const npxCalls = (repoDir) =>
  existsSync(join(repoDir, "npx.log")) ? readFileSync(join(repoDir, "npx.log"), "utf8").trim().split("\n").filter(Boolean) : [];
const readIf = (p) => (existsSync(p) ? readFileSync(p, "utf8") : null);
const seedHash = (repoDir, content) => writeFileSync(join(repoDir, ".sandcastle", ".image-build-hash"), content);
const seedState = (repoDir, content) => writeFileSync(join(repoDir, ".sandcastle", ".pi-state"), content);

// --- shape (the TDD proof: RED until the phase lands) --------------------------

test("#152 C4 shape: the battery lives in bin/lib/interactivebuild.sh behind phase_interactive_build", () => {
  const src = readFileSync(MODULE, "utf8");
  assert.match(src, /^phase_interactive_build\(\) \{/m, "the entry function must exist");
  // The module carries its own dependencies (#142 convention — afkslice
  // precedent): no edge back into the installer.
  assert.match(src, /source "\$IBUILD_DIR\/statsize\.sh" \|\| return 1/, "must self-source statsize.sh (stat_size for the pi-context probe)");
  assert.match(src, /source "\$IBUILD_DIR\/imagebuild\.sh" \|\| return 1/, "must self-source imagebuild.sh (hash/freshness/build/pi-state)");
  assert.match(src, /source "\$IBUILD_DIR\/secretgate\.sh" \|\| return 1/, "must self-source secretgate.sh (the gate a phase carries, #142)");
  // Header documents the contract.
  for (const g of ["DF", "IMAGE", "SKIP_BUILD", "NPM_EXTENSIONS", "LOOSE_EXTENSIONS", "PI_CONFIG_FILES", "ENV_FILE"]) {
    assert.ok(src.includes(g), `the header must document the config global ${g}`);
  }
  assert.ok(src.includes(".sandcastle/.image-build-hash") && src.includes(".sandcastle/.pi-state"), "the header must document the artifacts written");
  // The moved interactive gate call site (spec §8) — with its comment.
  assert.ok(src.includes('secret_literal_gate "$DF" .sandcastle/tui.mts'), "the interactive secret-literal gate call site moved with the battery");
  // The battery body really moved: the in-image probes exist here.
  assert.ok(src.includes("docker run --rm --entrypoint sh"), "the smoke probes live in the module");
  assert.ok(src.includes("docker run --rm --entrypoint pi"), "the pi probes live in the module");
});

test("#152 C4 shape: the installer dispatches and keeps only the banner", () => {
  const src = readFileSync(INSTALLER, "utf8");
  assert.match(src, /^source "\$SCRIPT_DIR\/lib\/interactivebuild\.sh"$/m, "installer must source bin/lib/interactivebuild.sh");
  assert.match(src, /^errtrap_phase "image build \+ smoke"$/m, "the battery must stay a named errtrap phase (#160)");
  assert.match(src, /^phase_interactive_build$/m, "the installer keeps only the dispatch");
  assert.ok(!src.includes('secret_literal_gate "$DF"'), "the interactive gate call site must be gone from the installer (moved to the module)");
  assert.ok(!src.includes("docker run --rm --entrypoint pi"), "the in-image probes must be gone from the installer");
  assert.ok(
    !src.includes("build + smoke battery and done banner stay installer-side"),
    "the stale boundary claim must be gone — the battery moved (#152 C4)",
  );
});

// --- behavior: the battery contract --------------------------------------------

test("SKIP_BUILD never invokes docker or builds — and commits no hash/state", () => {
  const repo = fixtureRepo();
  try {
    const r = runPhase(repo, { globals: { skipBuild: 1 } });
    assert.equal(r.status, 0, `phase failed: ${r.stderr}`);
    assert.deepEqual(dockerCalls(repo), [], "--skip-build must not invoke docker at all");
    assert.deepEqual(npxCalls(repo), [], "--skip-build must not build");
    assert.match(r.stdout, /--skip-build: skipping the interactive image build/);
    assert.match(r.stdout, /npx @ai-hero\/sandcastle docker build-image/);
    assert.equal(readIf(join(repo, ".sandcastle", ".image-build-hash")), null, "no hash write under --skip-build");
    assert.equal(readIf(join(repo, ".sandcastle", ".pi-state")), null, "no pi-state write under --skip-build");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("matching hash + fresh pi-state skips the build and every probe (exactly one inspect)", () => {
  const repo = fixtureRepo();
  try {
    seedHash(repo, EXPECTED_HASH + "\n");
    seedState(repo, EXPECTED_MANIFEST + "\n");
    const r = runPhase(repo);
    assert.equal(r.status, 0, `phase failed: ${r.stderr}`);
    assert.deepEqual(dockerCalls(repo), [`docker image inspect ${IMAGE}`], "only the freshness inspect may run");
    assert.deepEqual(npxCalls(repo), [], "a fresh image must not rebuild");
    assert.match(r.stdout, /is up to date — skipping build \+ smoke tests\./);
    assert.match(r.stdout, /Force a rebuild: rm/);
    assert.equal(readIf(join(repo, ".sandcastle", ".image-build-hash")), EXPECTED_HASH + "\n", "hash untouched");
    assert.equal(readIf(join(repo, ".sandcastle", ".pi-state")), EXPECTED_MANIFEST + "\n", "pi-state untouched");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("stale hash with fresh pi-state: plain rebuild, then probes in the documented order, writes last", () => {
  const repo = fixtureRepo();
  try {
    seedHash(repo, "stale-not-the-hash\n");
    seedState(repo, EXPECTED_MANIFEST + "\n");
    const r = runPhase(repo);
    assert.equal(r.status, 0, `phase failed: ${r.stderr}`);
    const dc = dockerCalls(repo);
    assert.equal(dc.length, 12, `expected freshness inspect + existence inspect + 7 probe runs + 4 stop-path calls (run/stop/inspect/rm, #225); got:\n${dc.join("\n")}`);
    assert.match(dc[0], /^docker image inspect /, "1. freshness inspect");
    assert.match(dc[1], /^docker image inspect /, "2. post-build existence inspect");
    assert.match(dc[2], /^docker run --rm --entrypoint sh .*sandcastle-entrypoint\.sh/, "3. wrapper/permission probe");
    assert.match(dc[3], /^docker run --rm --entrypoint pi .*--version/, "4. pi --version probe");
    assert.match(dc[4], /^docker run --rm --entrypoint sh .*\.sandcastle-config/, "5. writability probe");
    assert.match(dc[5], /^docker run --rm --entrypoint sh .*npm\/node_modules/, "6. extensions + tools probe");
    assert.match(dc[6], /^docker run --rm --entrypoint sh .*ts-trial/, "7. tailscale binaries + double-start guard probe (#219)");
    assert.match(dc[7], /^docker run -d --name sandcastle-hold-probe/, "8. stop-path probe: real ENTRYPOINT+CMD, detached (#225)");
    assert.match(dc[8], /^docker stop sandcastle-hold-probe/, "9. stop-path probe: docker stop (the TERM the holder must trap)");
    assert.match(dc[9], /^docker inspect --format/, "10. stop-path probe: exit-code read (0 = trap fired; 137 = broken)");
    assert.match(dc[10], /^docker rm sandcastle-hold-probe/, "11. stop-path probe: cleanup");
    assert.match(dc[11], /^docker run --rm --entrypoint pi .* list/, "12. pi list probe");
    assert.equal(npxCalls(repo).length, 1, "exactly one build");
    assert.match(npxCalls(repo)[0], /docker build-image --image-name sandcastle:c4fixture/);
    assert.ok(!dc.some((l) => /docker rmi|builder prune/.test(l)), "fresh pi-state must take the PLAIN build path (no cache defeat, #153)");
    // Info order pins the documented battery sequence.
    const seq = [
      "Building sandbox image",
      "Smoke test:",
      "entrypoint wrapper present, pi config dir writable, config not baked.",
      "pi runs inside the image as your UID.",
      "pi config dir is writable by the runtime user.",
      "extensions verified in image",
      "tailscale verified in image (binaries + pidfile-guarded single daemon).",
      "stop-path teardown verified in image (CMD holder traps SIGTERM, exits clean).",
      "pi list inside the image:",
      "Egress note:",
    ];
    let pos = -1;
    for (const m of seq) {
      const at = r.stdout.indexOf(m, pos + 1);
      assert.ok(at > pos, `step out of order or missing: "${m}"`);
      pos = at;
    }
    // Writes happen only after everything passed.
    assert.equal(readIf(join(repo, ".sandcastle", ".image-build-hash")), EXPECTED_HASH + "\n");
    assert.equal(readIf(join(repo, ".sandcastle", ".pi-state")), EXPECTED_MANIFEST + "\n");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("pi-state drift forces the cache-defeating rebuild before the build (#153)", () => {
  const repo = fixtureRepo();
  try {
    seedHash(repo, "stale-not-the-hash\n");
    seedState(repo, "pi-core 0.0.0\n"); // a manifest the host no longer matches
    const r = runPhase(repo);
    assert.equal(r.status, 0, `phase failed: ${r.stderr}`);
    const dc = dockerCalls(repo);
    assert.match(r.stdout, /Host pi state changed since the last build — forcing a cache-defeating rebuild \(#153\)/);
    // The forced path's exact docker sequence: freshness inspect (hash is
    // stale) → old-ID inspect → rmi -f → builder prune → [the npx build] →
    // existence inspect → new-ID inspect → the 7 probes + the 4 stop-path
    // calls (#225). The stub prints no
    // image ID, so the replay arbiter's old/new are both empty (first-build
    // shape) — the ORDER is the pin.
    assert.equal(dc.length, 16, `forced path docker calls:\n${dc.join("\n")}`);
    assert.match(dc[0], /^docker image inspect sandcastle:c4fixture$/, "1. freshness inspect (hash stale)");
    assert.match(dc[1], /^docker image inspect --format/, "2. old image ID");
    assert.match(dc[2], /^docker rmi -f /, "3. cache defeat: rmi -f");
    assert.match(dc[3], /^docker builder prune -f/, "4. cache defeat: builder prune");
    assert.match(dc[4], /^docker image inspect sandcastle:c4fixture$/, "5. post-build existence");
    assert.match(dc[5], /^docker image inspect --format/, "6. new image ID");
    assert.equal(npxCalls(repo).length, 1, "exactly one build on the forced path");
    assert.equal(readIf(join(repo, ".sandcastle", ".image-build-hash")), EXPECTED_HASH + "\n", "hash written after the forced rebuild verified");
    assert.equal(readIf(join(repo, ".sandcastle", ".pi-state")), EXPECTED_MANIFEST + "\n", "state re-committed after the forced rebuild");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("a failing probe dies BEFORE image_hash_write / pi_state_write — the next run retries", () => {
  const repo = fixtureRepo();
  try {
    const r = runPhase(repo, { env: { DOCKER_RUN_FAIL: "npm/node_modules" } });
    assert.equal(r.status, 9, "the harness die must be the exit (fail-closed)");
    assert.match(r.stderr, /Extension smoke test failed/);
    // Earlier probes ran and reported; the later steps never happened.
    assert.match(r.stdout, /entrypoint wrapper present/);
    assert.match(r.stdout, /pi runs inside the image as your UID\./);
    assert.match(r.stdout, /pi config dir is writable by the runtime user\./);
    assert.ok(!r.stdout.includes("extensions verified"), "the failed probe must not report success");
    assert.ok(!r.stdout.includes("Egress note"), "the battery must die before the tail notes");
    assert.equal(readIf(join(repo, ".sandcastle", ".image-build-hash")), null, "NO hash write after a failed probe");
    assert.equal(readIf(join(repo, ".sandcastle", ".pi-state")), null, "NO pi-state write after a failed probe");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("the interactive secret gate runs BEFORE any build or probe (moved call site order)", () => {
  const repo = fixtureRepo();
  try {
    writeFileSync(join(repo, ".sandcastle", "tui.mts"), "const key = 'sk-0123456789abcdef';\n");
    const r = runPhase(repo);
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

test("the pi-list failure is a warning, not a die — and its temp file is cleaned up", () => {
  const repo = fixtureRepo();
  try {
    // "list" (lowercase) appears only in the pi-list probe's argv — the -e
    // env args use UPPERCASE _LIST names — so this kills exactly that probe.
    const r = runPhase(repo, { env: { DOCKER_RUN_FAIL: "list" } });
    assert.equal(r.status, 0, `phase failed: ${r.stderr}`);
    assert.match(r.stderr, /pi list failed inside the image/);
    assert.equal(readIf(join(repo, ".sandcastle", ".image-build-hash")), EXPECTED_HASH + "\n", "the soft probe must not block the hash commit");
    // The mktemp scratch file must be gone (rm -f on both branches): the
    // sandboxed TMPDIR must hold nothing afterwards.
    const tmpFiles = [];
    const walk = (d) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        if (e.isDirectory()) walk(join(d, e.name));
        else tmpFiles.push(e.name);
      }
    };
    walk(join(repo, ".tmp"));
    assert.deepEqual(tmpFiles, [], "the pi-list scratch file must be removed on both branches");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
