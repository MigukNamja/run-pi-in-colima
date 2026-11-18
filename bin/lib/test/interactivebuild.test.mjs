import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const MODULE = resolve(ROOT, "bin", "lib", "interactivebuild.sh");
const INSTALLER = resolve(ROOT, "bin", "init-repo.sh");

const IMAGE = "sandcastle:c4fixture";

const DF_LOOP = 'RUN cd /home/agent && for p in pkg-a pkg-b ; do pi install "npm:$p" --no-approve || exit 1; done';
const DF_BYTES = Buffer.from(`FROM node:22-bookworm\n${DF_LOOP}\nCMD ["sleep", "infinity"]\n`);
const EP_BYTES = Buffer.from("#!/bin/sh\nexec sleep infinity\n");

const EXPECTED_HASH = createHash("sha256").update(DF_BYTES).update(EP_BYTES).digest("hex");
const EXPECTED_MANIFEST = "pi-core 1.2.3\npkg pkg-a 9.9.9\npkg pkg-b absent";


function fixtureRepo() {
  const dir = mkdtempSync(join(tmpdir(), "ibuild-"));
  mkdirSync(join(dir, ".sandcastle"), { recursive: true });
  writeFileSync(join(dir, ".sandcastle", "Dockerfile"), DF_BYTES);
  writeFileSync(join(dir, ".sandcastle", "entrypoint.sh"), EP_BYTES);
  writeFileSync(join(dir, ".sandcastle", "tui.mts"), "export const config = { model: 'x' };\n");
  mkdirSync(join(dir, "stub"), { recursive: true });
  mkdirSync(join(dir, ".tmp"), { recursive: true });
  writeFileSync(
    join(dir, "stub", "docker"),
    [
      "#!/usr/bin/env bash",
      'line="docker $*"; printf \'%s\\n\' "${line//$\'\\n\'/ }" >> "$DOCKER_LOG"',
      'if [ "$1" = "image" ] && [ "$2" = "inspect" ]; then exit 0; fi',
      'if [ "$1" = "inspect" ] && [ "$2" = "--format={{.State.ExitCode}}" ]; then printf "0\\n"; exit 0; fi',
      'if [ "$1" = "run" ] && [ -n "${DOCKER_RUN_FAIL:-}" ]; then',
      '  for a in "$@"; do case "$a" in *"$DOCKER_RUN_FAIL"*) exit 1 ;; esac; done',
      "fi",
      "exit 0",
    ].join("\n"),
  );
  writeFileSync(join(dir, "stub", "npx"), '#!/usr/bin/env bash\nprintf \'%s\\n\' "npx $*" >> "$NPX_LOG"\nexit 0\n');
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


test("#152 C4 shape: the battery lives in bin/lib/interactivebuild.sh behind phase_interactive_build", () => {
  const src = readFileSync(MODULE, "utf8");
  assert.match(src, /^phase_interactive_build\(\) \{/m, "the entry function must exist");
  assert.match(src, /source "\$IBUILD_DIR\/statsize\.sh" \|\| return 1/, "must self-source statsize.sh (stat_size for the pi-context probe)");
  assert.match(src, /source "\$IBUILD_DIR\/imagebuild\.sh" \|\| return 1/, "must self-source imagebuild.sh (hash/freshness/build/pi-state)");
  assert.match(src, /source "\$IBUILD_DIR\/secretgate\.sh" \|\| return 1/, "must self-source secretgate.sh (the gate a phase carries, #142)");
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
    assert.match(r.stdout, /is up to date — skipping build\./);
    assert.match(r.stdout, /Force a rebuild: rm/);
    assert.equal(readIf(join(repo, ".sandcastle", ".image-build-hash")), EXPECTED_HASH + "\n", "hash untouched");
    assert.equal(readIf(join(repo, ".sandcastle", ".pi-state")), EXPECTED_MANIFEST + "\n", "pi-state untouched");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

const staleScenarioRepo = fixtureRepo();
seedHash(staleScenarioRepo, "stale-not-the-hash\n");
seedState(staleScenarioRepo, EXPECTED_MANIFEST + "\n");
const staleScenarioRun = runPhase(staleScenarioRepo);
const staleScenario = () => ({ repo: staleScenarioRepo, r: staleScenarioRun });
after(() => {
  rmSync(staleScenarioRepo, { recursive: true, force: true });
});

test("stale hash with fresh pi-state: the phase passes and stages exactly 14 docker calls, freshness inspect then existence inspect", () => {
  const { repo, r } = staleScenario();
  const dc = dockerCalls(repo);
  assert.equal(r.status, 0, `phase failed: ${r.stderr}`);
  assert.equal(dc.length, 14, `expected freshness inspect + existence inspect + 9 probe runs + 4 stop-path calls (run/stop/inspect/rm, #225); got:\n${dc.join("\n")}`);
  assert.match(dc[0], /^docker image inspect /, "1. freshness inspect");
  assert.match(dc[1], /^docker image inspect /, "2. post-build existence inspect");
});

test("stale hash with fresh pi-state: probes 1-4 run in the documented order — wrapper, pi version, writability, gitleaks (#497)", () => {
  const { repo } = staleScenario();
  const dc = dockerCalls(repo);
  assert.match(dc[2], /^docker run --rm --entrypoint sh .*sandcastle-entrypoint\.sh/, "3. wrapper/permission probe");
  assert.match(dc[3], /^docker run --rm --entrypoint pi .*--version/, "4. pi --version probe");
  assert.match(dc[4], /^docker run --rm --entrypoint sh .*\.sandcastle-config/, "5. writability probe");
  assert.match(dc[5], /^docker run --rm --entrypoint sh .*gitleaks version/, "6. gitleaks presence + pinned-version probe (#497)");
  assert.match(dc[6], /^docker run --rm --entrypoint sh .*RW_EXPECT=.*repowise --version/, "7. repowise presence + pinned-version probe (#861)");
});

test("stale hash with fresh pi-state: probes 5-7 — extensions, tailscale guard (#219), and the stop-path hold starts detached (#225)", () => {
  const { repo } = staleScenario();
  const dc = dockerCalls(repo);
  assert.match(dc[7], /^docker run --rm --entrypoint sh .*npm\/node_modules/, "8. extensions + tools probe");
  assert.match(dc[8], /^docker run --rm --entrypoint sh .*ts-trial/, "9. tailscale binaries + double-start guard probe (#219)");
  assert.match(dc[9], /^docker run -d --name sandcastle-hold-probe/, "10. stop-path probe: real ENTRYPOINT+CMD, detached (#225)");
});

test("stale hash with fresh pi-state: the stop-path probe stops, reads the trap's exit code, cleans up, and the pi list probe closes the sequence (#225)", () => {
  const { repo } = staleScenario();
  const dc = dockerCalls(repo);
  assert.match(dc[10], /^docker stop sandcastle-hold-probe/, "11. stop-path probe: docker stop (the TERM the holder must trap)");
  assert.match(dc[11], /^docker inspect --format/, "12. stop-path probe: exit-code read (0 = trap fired; 137 = broken)");
  assert.match(dc[12], /^docker rm sandcastle-hold-probe/, "13. stop-path probe: cleanup");
  assert.match(dc[13], /^docker run --rm --entrypoint pi .* list/, "14. pi list probe");
});

test("stale hash with fresh pi-state: exactly one plain build through image_ensure, in the default .sandcastle context (#153, #283)", () => {
  const { repo } = staleScenario();
  const dc = dockerCalls(repo);
  assert.equal(npxCalls(repo).length, 1, "exactly one build");
  assert.ok(!npxCalls(repo)[0].includes("--dockerfile"), "the installer builds the default .sandcastle/ context — the rendered Dockerfile's COPY paths (entrypoint.sh, .pi/) are .sandcastle-relative, and --dockerfile would flip the context to the repo root (#283's regression)");
  assert.match(npxCalls(repo)[0], /docker build-image --image-name sandcastle:c4fixture/, "the tag must stay explicit through image_ensure");
  assert.ok(!dc.some((l) => /docker rmi|builder prune/.test(l)), "fresh pi-state must take the PLAIN build path (no cache defeat, #153)");
});

test("stale hash with fresh pi-state: the console narrates the probes in the documented order", () => {
  const { r } = staleScenario();
  const seq = [
    "Building image sandcastle:c4fixture",
    "Smoke test:",
    "entrypoint wrapper present, pi config dir writable, config not baked.",
    "pi runs inside the image as your UID.",
    "pi config dir is writable by the runtime user.",
    "gitleaks 8.30.1 verified in image (agent commits need no install).",
    "repowise 0.61.0 verified in image (the health step runs in the TUI session).",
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
});

test("stale hash with fresh pi-state: the run writes the build hash and pi-state manifest last", () => {
  const { repo } = staleScenario();
  assert.equal(readIf(join(repo, ".sandcastle", ".image-build-hash")), EXPECTED_HASH + "\n");
  assert.equal(readIf(join(repo, ".sandcastle", ".pi-state")), EXPECTED_MANIFEST + "\n");
});

test("pi-state drift forces the cache-defeating rebuild before the build (#153)", () => {
  const repo = fixtureRepo();
  try {
    seedHash(repo, "stale-not-the-hash\n");
    seedState(repo, "pi-core 0.0.0\n");
    const r = runPhase(repo);
    assert.equal(r.status, 0, `phase failed: ${r.stderr}`);
    const dc = dockerCalls(repo);
    assert.match(r.stdout, /Host pi state changed since the last build — forcing a cache-defeating rebuild \(#153\)/);
    assert.equal(dc.length, 18, `forced path docker calls:\n${dc.join("\n")}`);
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

function seedLoose(repo) {
  mkdirSync(join(repo, ".sandcastle", ".pi", "extensions"), { recursive: true });
  writeFileSync(join(repo, ".sandcastle", ".pi", "extensions", "ext.js"), "export default 1;\n");
}

function seedRepoOwned(repo) {
  const ext = join(repo, ".sandcastle", ".pi", "extensions");
  mkdirSync(join(ext, "subagent"), { recursive: true });
  for (const f of ["prompt-history.ts", "skill-tool.ts", "herdr-agent-state.ts", join("subagent", "index.ts")]) {
    writeFileSync(join(ext, f), "export default 1;\n");
  }
}

test("the in-image extension assertion covers exactly what the packaging dir baked — the repo-owned set (presence-filtered) and loose items", () => {
  const repo = fixtureRepo();
  try {
    seedLoose(repo);
    seedRepoOwned(repo);
    const r = runPhase(repo);
    assert.equal(r.status, 0, `phase failed: ${r.stderr}`);
    const probe = dockerCalls(repo).find((l) => l.includes("npm/node_modules"));
    assert.ok(probe, "the extensions probe must run");
    assert.match(probe, /REPO_IMG_LIST=prompt-history\.ts subagent skill-tool\.ts herdr-agent-state\.ts /, "the repo-provisioned set is asserted in the image (#374): all four paths, presence-filtered exactly as scanned");
    assert.match(probe, /LOOSE_IMG_LIST=ext\.js /, "a packaged loose item is asserted in the image");
    assert.match(r.stdout, /extensions verified in image \(\d+ npm packages \+ 4 repo-owned extensions \+ 1 loose items/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("a loose extension absent from the packaging dir is not asserted — the scaffold warned-skipped it, so the image honestly lacks it", () => {
  const repo = fixtureRepo();
  try {
    seedRepoOwned(repo);
    const r = runPhase(repo);
    assert.equal(r.status, 0, `phase failed: ${r.stderr}`);
    const probe = dockerCalls(repo).find((l) => l.includes("npm/node_modules"));
    assert.ok(probe, "the extensions probe must run");
    assert.ok(
      !probe.includes("LOOSE_IMG_LIST=ext.js"),
      "the absent item must not reach the probe's assertion list — LOOSE_EXTENSIONS are host-sourced (~/.pi/agent/extensions), so a throwaway-HOME e2e run or a fresh host has none, and demanding the full list in-image hard-fails provisioning right after the scaffold promised 'skipped'",
    );
    assert.match(probe, /LOOSE_IMG_LIST= /, "the env must reach the probe EMPTY — the loose loop no-ops instead of asserting an empty token");
    assert.match(r.stderr, /loose extensions not packaged/, "the end-state warn must name the degradation plainly, not only mid-scaffold");
    assert.match(r.stdout, /extensions verified in image \(\d+ npm packages \+ 4 repo-owned extensions \+ 0 loose items/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("a repo-owned extension absent from the packaging dir is not asserted — the scaffold warned-skipped it (#374: a missing installer source degrades, never dies)", () => {
  const repo = fixtureRepo();
  try {
    seedLoose(repo);
    const r = runPhase(repo);
    assert.equal(r.status, 0, `phase failed: ${r.stderr}`);
    const probe = dockerCalls(repo).find((l) => l.includes("npm/node_modules"));
    assert.ok(probe, "the extensions probe must run");
    assert.ok(
      !probe.includes("REPO_IMG_LIST=prompt-history"),
      "the absent item must not reach the probe's assertion list — the repo-owned set comes from the installer checkout, so an installer checkout missing a source warns rather than dies (#374)",
    );
    assert.match(probe, /REPO_IMG_LIST= /, "the env must reach the probe EMPTY — the repo-owned loop no-ops instead of asserting an empty token");
    assert.match(r.stderr, /repo-owned extensions not packaged/, "the end-state warn must name the degradation plainly, not only mid-scaffold");
    assert.match(r.stdout, /extensions verified in image \(\d+ npm packages \+ 0 repo-owned extensions \+ 1 loose items/);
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
    const r = runPhase(repo, { env: { DOCKER_RUN_FAIL: "list" } });
    assert.equal(r.status, 0, `phase failed: ${r.stderr}`);
    assert.match(r.stderr, /pi list failed inside the image/);
    assert.equal(readIf(join(repo, ".sandcastle", ".image-build-hash")), EXPECTED_HASH + "\n", "the soft probe must not block the hash commit");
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

test("#528 smoke_stop_path tears down the probe and dies with the remedy when the stop probe fails", () => {
  const repo = mkdtempSync(join(tmpdir(), "ibuild-stopfail-"));
  try {
    const script = [
      "set -euo pipefail",
      `cd ${JSON.stringify(repo)}`,
      'die() { printf \'%s\\n\' "ERROR: $*" >&2; exit 9; }',
      'info() { printf \'==> %s\\n\' "$*"; }',
      'warn() { :; }',
      `source ${JSON.stringify(MODULE)}`,
      'docker() { return 1; }',
      `IMAGE=${JSON.stringify(IMAGE)}`,
      "smoke_stop_path",
      "",
    ].join("\n");
    const r = spawnSync("bash", ["-c", script], { encoding: "utf8", env: process.env });
    assert.equal(r.status, 9, `the die must carry exit 9, got ${r.status}: ${r.stderr}`);
    assert.match(r.stderr, /ERROR: Stop-path smoke test failed/, "the refusal names the failed stop-path probe");
    assert.match(r.stderr, /sandcastle-hold\.sh/, "the remedy points at the hold trap");
    assert.equal(r.stdout, "", "the success banner never prints");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
