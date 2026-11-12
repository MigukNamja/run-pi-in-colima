import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { requiresState } from "../.github/scripts/deps-satisfied.mjs";

const LIB = resolve(import.meta.dirname, "..", "bin", "lib", "imagebuild.sh");
const PREDICATE = resolve(import.meta.dirname, "..", ".github", "scripts", "deps-satisfied.mjs");
const HASH = (s) => createHash("sha256").update(s).digest("hex");

function stubs(dir) {
  const bin = join(dir, "bin-stub");
  rmSync(bin, { recursive: true, force: true });
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    join(bin, "docker"),
    [
      "#!/usr/bin/env bash",
      'printf \'%s\\n\' "docker $*" >> "$DOCKER_LOG"',
      'if [ "$1" = "image" ] && [ "$2" = "inspect" ]; then',
      '  if [ -n "${FRONTEND_LABEL_VALUE:-}" ]; then printf \'%s\\n\' "$FRONTEND_LABEL_VALUE"; fi',
      "  exit 0",
      "fi",
      'if [ "$1" = "run" ]; then',
      '  if [ -n "${FRONTEND_BAKED_ONCE_FILE:-}" ] && [ -s "$FRONTEND_BAKED_ONCE_FILE" ]; then',
      '    cat "$FRONTEND_BAKED_ONCE_FILE"',
      '    rm -f "$FRONTEND_BAKED_ONCE_FILE"',
      "  fi",
      '  if [ -n "${FRONTEND_BAKED_VALUE:-}" ]; then printf \'%s\\n\' "$FRONTEND_BAKED_VALUE"; fi',
      '  exit "${FRONTEND_BAKED_EXIT:-0}"',
      "fi",
      "exit 0",
    ].join("\n"),
  );
  writeFileSync(join(bin, "npx"), '#!/usr/bin/env bash\nprintf \'%s\\n\' "npx $*" >> "$NPX_LOG"\nexit 0\n');
  for (const b of ["sha256sum", "awk", "cat", "mktemp", "rm", "sed", "head", "git"]) {
    if (existsSync(`/usr/bin/${b}`)) symlinkSync(`/usr/bin/${b}`, join(bin, b));
  }
  for (const f of ["docker", "npx"]) chmodSync(join(bin, f), 0o755);
  return bin;
}

function fixture(dir, { lockBytes = "lock payload v1\n" } = {}) {
  mkdirSync(join(dir, "vito", "front-end"), { recursive: true });
  writeFileSync(join(dir, "vito", "front-end", "package-lock.json"), lockBytes);
  return HASH(lockBytes);
}

function run(dir, caseScript, extraEnv = {}) {
  return spawnSync("bash", ["-euo", "pipefail", "-c", `source "$LIB" && ${caseScript}`], {
    encoding: "utf8",
    cwd: dir,
    env: {
      ...process.env,
      LIB,
      PATH: `${stubs(dir)}:${process.env.PATH}`,
      DOCKER_LOG: join(dir, "docker.log"),
      NPX_LOG: join(dir, "npx.log"),
      ...extraEnv,
    },
  });
}

const dockerLog = (dir) => (existsSync(join(dir, "docker.log")) ? readFileSync(join(dir, "docker.log"), "utf8") : "");
const npxLog = (dir) => (existsSync(join(dir, "npx.log")) ? readFileSync(join(dir, "npx.log"), "utf8") : "");

test("#600 frontend_tree_ensure: a label matching the current lockfile is a no-op — no build, no container read", () => {
  const dir = mkdtempSync(join(tmpdir(), "frontendtree-"));
  try {
    const h = fixture(dir);
    const r = run(dir, "frontend_tree_ensure sandcastle:afk .sandcastle/Dockerfile.afk", { FRONTEND_LABEL_VALUE: h });
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(dockerLog(dir), /docker run/, "a fresh label must not spend a container read");
    assert.doesNotMatch(dockerLog(dir), /docker build/, "a fresh label must not rebuild");
    assert.equal(npxLog(dir), "", "a fresh label must not rebuild via the sandcastle CLI");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#600 frontend_tree_ensure: a fresh baked tree with a missing label is stamped, never rebuilt", () => {
  const dir = mkdtempSync(join(tmpdir(), "frontendtree-"));
  try {
    const h = fixture(dir);
    const r = run(dir, "frontend_tree_ensure sandcastle:afk .sandcastle/Dockerfile.afk", { FRONTEND_BAKED_VALUE: h });
    assert.equal(r.status, 0, r.stderr);
    assert.match(dockerLog(dir), /docker build -q -t sandcastle:afk/, "the fresh tree must be labelled");
    assert.match(r.stdout, /stamping the image's baked vito\/front-end tree/);
    assert.equal(npxLog(dir), "", "a fresh baked tree must not trigger a rebuild");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#600 frontend_tree_ensure: a stale baked tree rebuilds exactly once, then stamps the new label", () => {
  const dir = mkdtempSync(join(tmpdir(), "frontendtree-"));
  try {
    const h = fixture(dir);
    const onceFile = join(dir, "baked-once");
    writeFileSync(onceFile, `${HASH("older lockfile\n")}\n`);
    const r = run(dir, "frontend_tree_ensure sandcastle:afk .sandcastle/Dockerfile.afk", {
      FRONTEND_BAKED_ONCE_FILE: onceFile,
      FRONTEND_BAKED_VALUE: h,
      FRONTEND_LABEL_VALUE: HASH("older lockfile\n"),
    });
    assert.equal(r.status, 0, r.stderr);
    const builds = npxLog(dir).trim().split("\n").filter(Boolean);
    assert.equal(builds.length, 1, "a lockfile drift must rebuild exactly once");
    assert.match(dockerLog(dir), /docker build -q -t sandcastle:afk/, "the rebuilt image must be labelled");
    assert.match(r.stdout, /rebuilding sandcastle:afk once/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#600 frontend_tree_ensure: a rebuilt image still naming the wrong lockfile is a capability refusal naming both hashes", () => {
  const dir = mkdtempSync(join(tmpdir(), "frontendtree-"));
  try {
    const h = fixture(dir);
    const r = run(dir, "frontend_tree_ensure sandcastle:afk .sandcastle/Dockerfile.afk", {
      FRONTEND_BAKED_VALUE: HASH("concurrent edit\n"),
    });
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /capability refusal/);
    assert.match(r.stderr, new RegExp(HASH("concurrent edit\n")), "the refusal must name the baked tree's lockfile hash");
    assert.match(r.stderr, new RegExp(h), "the refusal must name the repo lockfile's hash");
    assert.match(r.stderr, /re-run the launcher/, "the refusal must carry the next action");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#600/#611 frontend_tree_ensure: a missing lockfile means the repo ships no front end — a named no-op, no docker, and <no value> labels count as absent", () => {
  const dir = mkdtempSync(join(tmpdir(), "frontendtree-"));
  try {
    mkdirSync(join(dir, "vito", "front-end"), { recursive: true });
    const r = run(dir, "frontend_tree_ensure sandcastle:afk .sandcastle/Dockerfile.afk");
    assert.equal(r.status, 0, "a provisioned repo has no vito/front-end, so the check must stand down rather than refuse the launch");
    assert.match(r.stdout, /no front end/, "the stand-down is told aloud, never silent");
    assert.equal(dockerLog(dir), "", "no front end means no docker build, no label read, no container");
    const withLabel = run(dir, "frontend_label_read sandcastle:afk", { FRONTEND_LABEL_VALUE: "<no value>" });
    assert.equal(withLabel.status, 0);
    assert.equal(withLabel.stdout, "\n", "docker's <no value> must read as no label");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#611 frontend_bake_stage: the stage renders only when the repo carries the front-end lockfile it COPYs", () => {
  const dir = mkdtempSync(join(tmpdir(), "frontendtree-"));
  try {
    const absent = run(dir, "frontend_bake_stage");
    assert.equal(absent.status, 0, absent.stderr);
    assert.equal(absent.stdout, "", "a front-end-less repo renders an empty stage — docker's COPY on a missing context path fails the whole build");
    fixture(dir);
    const present = run(dir, "frontend_bake_stage");
    assert.equal(present.status, 0, present.stderr);
    assert.match(present.stdout, /^COPY vito\/front-end\/package\.json vito\/front-end\/package-lock\.json \/tmp\/fe-bake\/$/m, "the fixture's lockfile selects the COPY");
    assert.match(present.stdout, /\.vito-front-end-lockfile-sha256/, "the stage's marker rides with it");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#600 requiresState: present, absent, served and stale — the served tree is never provisioned", () => {
  const dir = mkdtempSync(join(tmpdir(), "frontendtree-"));
  try {
    mkdirSync(join(dir, "vendor", "tool"), { recursive: true });
    const lock = join(dir, "lock.txt");
    writeFileSync(lock, "lock payload\n");
    const served = HASH("lock payload\n");
    assert.equal(requiresState(dir, { path: "vendor/tool" }).state, "present", "the shared tree's own copy wins");
    assert.equal(requiresState(dir, { path: "vendor/none", hint: "x" }).state, "absent");
    assert.equal(requiresState(dir, { path: "vendor/none", servedBy: join(dir, "gone") }).state, "absent", "a vanished marker is absent, not stale");
    const marker = join(dir, "marker");
    writeFileSync(marker, `${served}\n`);
    assert.deepEqual(requiresState(dir, { path: "vendor/none", servedBy: marker, servedLockfile: "lock.txt" }), {
      state: "served",
      served,
      current: served,
    });
    writeFileSync(marker, `${HASH("older\n")}\n`);
    const stale = requiresState(dir, { path: "vendor/none", servedBy: marker, servedLockfile: "lock.txt" });
    assert.equal(stale.state, "stale");
    assert.equal(stale.served, HASH("older\n"));
    assert.equal(stale.current, served);
    rmSync(lock);
    assert.deepEqual(requiresState(dir, { path: "vendor/none", servedBy: marker, servedLockfile: "lock.txt" }).current, "unknown", "a missing lockfile must not crash the predicate");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#600 the deps-satisfied CLI prints the state and exits 0 served, 4 stale, 1 absent", () => {
  const dir = mkdtempSync(join(tmpdir(), "frontendtree-"));
  try {
    const lock = join(dir, "lock.txt");
    writeFileSync(lock, "lock payload\n");
    const marker = join(dir, "marker");
    const cli = (...args) => spawnSync(process.execPath, [PREDICATE, dir, ...args], { encoding: "utf8" });
    let r = cli("vendor/tool/node_modules");
    assert.equal(r.status, 1);
    assert.equal(r.stdout.trim(), "absent");
    r = cli("vendor/tool/node_modules", marker, "lock.txt");
    assert.equal(r.status, 1, "a missing marker is absent");
    writeFileSync(marker, `${HASH("lock payload\n")}\n`);
    r = cli("vendor/tool/node_modules", marker, "lock.txt");
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "served");
    writeFileSync(marker, `${HASH("older\n")}\n`);
    r = cli("vendor/tool/node_modules", marker, "lock.txt");
    assert.equal(r.status, 4);
    assert.equal(r.stdout.trim(), `stale ${HASH("older\n")} ${HASH("lock payload\n")}`);
    r = cli();
    assert.equal(r.status, 2, "missing arguments are a usage error");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#600 the deps-satisfied CLI answers through a symlinked entry path (macOS /var -> /private/var)", () => {
  const dir = mkdtempSync(join(tmpdir(), "frontendtree-link-"));
  try {
    writeFileSync(join(dir, "lock.txt"), "lock payload\n");
    const marker = join(dir, "marker");
    writeFileSync(marker, `${HASH("older\n")}\n`);
    mkdirSync(join(dir, "scripts"));
    symlinkSync(PREDICATE, join(dir, "scripts", "deps-satisfied.mjs"));
    const linked = join(dir, "scripts", "deps-satisfied.mjs");
    const r = spawnSync(process.execPath, [linked, dir, "vendor/tool/node_modules", marker, "lock.txt"], { encoding: "utf8" });
    assert.equal(r.status, 4, `the CLI must answer, not fall silent, when its entry path is a symlink:\n${r.stdout}${r.stderr}`);
    assert.equal(r.stdout.trim(), `stale ${HASH("older\n")} ${HASH("lock payload\n")}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
