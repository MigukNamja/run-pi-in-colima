import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

/**
 * Seam: #138/#272/#316/#508 — node_modules is ONE tree read by TWO runtimes
 * (the macOS host and the linux container) through the sandbox bind mount.
 * esbuild resolves `@esbuild/<platform-arch>` at require time from
 * process.platform, so a single tree that carries one package per reading
 * platform serves both at once. The module's contract is therefore additive:
 * ensure the running platform and the container platform, never remove
 * another platform's package, never reinstall the whole tree to flip.
 */

const ROOT = resolve(import.meta.dirname, "..");
const ND = resolve(ROOT, "bin", "lib", "nodedeps.sh");
const ERRTRAP = resolve(ROOT, "bin", "lib", "errtrap.sh");
const HOST = "darwin-arm64";
const CONTAINER = "linux-arm64";

function tree(platforms, withEsbuild = true) {
  const dir = mkdtempSync(join(tmpdir(), "nodedeps-"));
  const nm = join(dir, "node_modules");
  mkdirSync(nm, { recursive: true });
  if (withEsbuild) {
    mkdirSync(join(nm, "esbuild"));
    writeFileSync(join(nm, "esbuild", "package.json"), JSON.stringify({ optionalDependencies: { [`@esbuild/${HOST}`]: "^0.28.2" } }));
  }
  writeFileSync(
    join(dir, "package-lock.json"),
    JSON.stringify({
      packages: {
        [`node_modules/@esbuild/${HOST}`]: { version: "0.28.2" },
        [`node_modules/@esbuild/${CONTAINER}`]: { version: "0.28.2" },
      },
    }),
  );
  for (const p of platforms) withBinary(nm, p);
  return { dir, nm, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function withBinary(nm, plat, version = "0.28.2") {
  mkdirSync(join(nm, "@esbuild", plat, "bin"), { recursive: true });
  writeFileSync(join(nm, "@esbuild", plat, "bin", "esbuild"), "#!/bin/sh\nexit 0\n");
  writeFileSync(join(nm, "@esbuild", plat, "package.json"), JSON.stringify({ name: `@esbuild/${plat}`, version }));
}

function sandbox({ platforms, withEsbuild = true, dockerArch = "aarch64", npmBody = null } = {}) {
  const t = tree(platforms, withEsbuild);
  const stub = join(t.dir, "stub");
  mkdirSync(stub, { recursive: true });
  writeFileSync(join(stub, "docker"), `#!/usr/bin/env bash\n[ "$1" = info ] || exit 1\nprintf '%s\\n' "${dockerArch}"\nprintf '%s\\n' "$*" >> "$DOCKER_LOG"\n`);
  writeFileSync(
    join(stub, "npm"),
    npmBody ??
      [
        "#!/usr/bin/env bash",
        'printf "%s\\n" "$*" >> "$NPM_LOG"',
        'prev=""; prefix=""',
        'for a in "$@"; do [ "$prev" = "--prefix" ] && prefix="$a"; prev="$a"; done',
        'spec=""',
        'for a in "$@"; do case "$a" in @esbuild/*@*) spec="$a" ;; esac; done',
        'pkg="${spec%@*}"',
        '[ -n "$prefix" ] && [ -n "$pkg" ] || exit 1',
        'plat="${pkg#@esbuild/}"',
        'ver="${spec##*@}"',
        'mkdir -p "$prefix/node_modules/@esbuild/$plat/bin"',
        'printf "#!/bin/sh\\nexit 0\\n" > "$prefix/node_modules/@esbuild/$plat/bin/esbuild"',
        'printf "{\\"name\\":\\"@esbuild/%s\\",\\"version\\":\\"%s\\"}" "$plat" "$ver" > "$prefix/node_modules/@esbuild/$plat/package.json"',
        "exit 0",
      ].join("\n"),
  );
  for (const s of ["docker", "npm"]) chmodSync(join(stub, s), 0o755);
  return {
    ...t,
    npmLog: join(t.dir, "npm.log"),
    dockerLog: join(t.dir, "docker.log"),
    stub,
    cleanup: t.cleanup,
  };
}

function run(s, script, extraEnv = {}) {
  const env = {
    ...process.env,
    ND,
    PATH: `${s.stub}:${process.env.PATH}`,
    NPM_LOG: s.npmLog,
    DOCKER_LOG: s.dockerLog,
  };
  delete env.RPI_CONTAINER_PLATFORM;
  Object.assign(env, extraEnv);
  const r = spawnSync("bash", ["-c", 'source "$ND" && ' + script, "x", s.nm, HOST, "bin/tui.sh"], { encoding: "utf8", cwd: s.dir, env });
  const read = (p) => (existsSync(p) ? readFileSync(p, "utf8") : "");
  return { ...r, npmCalls: read(s.npmLog).trim().split("\n").filter(Boolean), dockerCalls: read(s.dockerLog).trim().split("\n").filter(Boolean) };
}

function list(s) {
  const dir = join(s.nm, "@esbuild");
  return existsSync(dir) ? readdirSync(dir).sort() : [];
}

test("both platforms present: no npm call, no mutation, launcher proceeds", () => {
  const s = sandbox({ platforms: [HOST, CONTAINER] });
  try {
    const r = run(s, 'nd_require_host_platform "$1" "$2" bin/tui.sh');
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.npmCalls, [], "an already-valid tree must never invoke npm");
    assert.deepEqual(list(s), [CONTAINER, HOST].sort(), "nothing removed, nothing added");
    assert.doesNotMatch(r.stderr, /adding just that package/, "no work claimed");
  } finally {
    s.cleanup();
  }
});

test("only the container platform missing: the host package survives, one package is added", () => {
  const s = sandbox({ platforms: [CONTAINER] });
  try {
    assert.ok(!existsSync(join(s.nm, "@esbuild", HOST, "bin", "esbuild")), "precondition: host package absent");
    const r = run(s, 'nd_require_host_platform "$1" "$2" bin/tui.sh');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, new RegExp(`no current @esbuild/${HOST} in node_modules \\(found: ${CONTAINER}\\)`), "names what is present");
    assert.match(r.stderr, /nothing else is touched/);
    assert.deepEqual(list(s), [CONTAINER, HOST].sort(), "both platforms resident after the top-up");
    assert.equal(r.npmCalls.length, 1, "exactly one package install");
    assert.match(r.npmCalls[0], /--prefix .* --no-save .*--offline @esbuild\/darwin-arm64@0\.28\.2/, "offline-first, exact lockfile version");
  } finally {
    s.cleanup();
  }
});

test("an offline cache miss falls back to one online attempt for that package only", () => {
  const s = sandbox({
    platforms: [CONTAINER],
    npmBody: [
      "#!/usr/bin/env bash",
      'printf "%s\\n" "$*" >> "$NPM_LOG"',
      'case "$*" in *--offline*) echo "npm error code ENOTCACHED" >&2; exit 1 ;; esac',
      'prev=""; prefix=""',
      'for a in "$@"; do [ "$prev" = "--prefix" ] && prefix="$a"; prev="$a"; done',
      'spec=""',
      'for a in "$@"; do case "$a" in @esbuild/*@*) spec="$a" ;; esac; done',
      'pkg="${spec%@*}"',
      'plat="${pkg#@esbuild/}"',
      'mkdir -p "$prefix/node_modules/@esbuild/$plat/bin"',
      'printf "#!/bin/sh\\nexit 0\\n" > "$prefix/node_modules/@esbuild/$plat/bin/esbuild"',
      'printf "{\\"name\\":\\"@esbuild/%s\\",\\"version\\":\\"%s\\"}" "$plat" "${spec##*@}" > "$prefix/node_modules/@esbuild/$plat/package.json"',
      "exit 0",
    ].join("\n"),
  });
  try {
    const r = run(s, 'nd_require_host_platform "$1" "$2" bin/tui.sh');
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.npmCalls.length, 2, "offline attempt, then the network-capable one");
    assert.match(r.npmCalls[0], /--offline/);
    assert.match(r.npmCalls[1], /--prefer-offline/);
    assert.deepEqual(list(s), [CONTAINER, HOST].sort());
  } finally {
    s.cleanup();
  }
});

test("the container platform comes from the daemon, and the host platform alone is not enough", () => {
  const s = sandbox({ platforms: [HOST] });
  try {
    const r = run(s, 'nd_require_host_platform "$1" "$2" bin/tui.sh');
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(list(s), [CONTAINER, HOST].sort(), "the linux side is ensured too");
    assert.equal(r.npmCalls.length, 1);
    assert.match(r.npmCalls[0], /@esbuild\/linux-arm64@/);
    assert.ok(r.dockerCalls.length >= 1, "the container platform is read from docker info");
  } finally {
    s.cleanup();
  }
});

test("an unreachable daemon falls back to the host architecture, never a bogus platform", () => {
  const s = sandbox({ platforms: [HOST], dockerArch: "" });
  try {
    const r = run(s, 'nd_container_platform');
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), `linux-${process.arch}`, "the VM shares the host CPU arch by default");
  } finally {
    s.cleanup();
  }
});

test("RPI_CONTAINER_PLATFORM overrides the daemon probe (an emulated VM)", () => {
  const s = sandbox({ platforms: [HOST], dockerArch: "aarch64" });
  try {
    const r = run(s, 'nd_container_platform', { RPI_CONTAINER_PLATFORM: "linux-x64" });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "linux-x64");
    assert.deepEqual(r.dockerCalls, [], "no probe when the operator pinned the platform");
  } finally {
    s.cleanup();
  }
});

test("not installed yet: no packages at all means the installer's job, not a launch blocker", () => {
  const s = sandbox({ platforms: [], withEsbuild: false, dockerArch: "aarch64" });
  try {
    const r = run(s, 'nd_require_host_platform "$1" "$2" bin/tui.sh');
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.npmCalls, []);
    assert.deepEqual(r.dockerCalls, [], "no toolchain probe before there is a tree to judge");
  } finally {
    s.cleanup();
  }
});

test("a stale platform package is replaced, not trusted — the binary and its version move together", () => {
  const s = sandbox({ platforms: [CONTAINER, HOST] });
  try {
    withBinary(s.nm, HOST, "0.27.0");
    const r = run(s, 'nd_require_host_platform "$1" "$2" bin/tui.sh');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, new RegExp(`no current @esbuild/${HOST} in node_modules \\(found: ${HOST} ${CONTAINER}\\)`), "the drift is named");
    assert.deepEqual(r.npmCalls.length, 1, "one package re-added");
    assert.equal(JSON.parse(readFileSync(join(s.nm, "@esbuild", HOST, "package.json"), "utf8")).version, "0.28.2");
    assert.deepEqual(list(s), [CONTAINER, HOST].sort(), "the other platform is never touched");
  } finally {
        s.cleanup();
  }
});

test("two concurrent repairs converge: both exit 0, one complete tree, no staging residue", async () => {
  const s = sandbox({
    platforms: [HOST],
    npmBody: [
      "#!/usr/bin/env bash",
      'printf "%s\\n" "$*" >> "$NPM_LOG"',
      "sleep 0.3",
      'prev=""; prefix=""',
      'for a in "$@"; do [ "$prev" = "--prefix" ] && prefix="$a"; prev="$a"; done',
      'spec=""',
      'for a in "$@"; do case "$a" in @esbuild/*@*) spec="$a" ;; esac; done',
      'pkg="${spec%@*}"',
      'plat="${pkg#@esbuild/}"',
      'mkdir -p "$prefix/node_modules/@esbuild/$plat/bin"',
      'printf "#!/bin/sh\\nexit 0\\n" > "$prefix/node_modules/@esbuild/$plat/bin/esbuild"',
      'printf "{\\"version\\":\\"0.28.2\\"}" > "$prefix/node_modules/@esbuild/$plat/package.json"',
      "exit 0",
    ].join("\n"),
  });
  try {
    const script = 'source "$ND" && nd_require_host_platform "$1" "$2" bin/tui.sh';
    const env = { ...process.env, ND, PATH: `${s.stub}:${process.env.PATH}`, NPM_LOG: s.npmLog, DOCKER_LOG: s.dockerLog };
    delete env.RPI_CONTAINER_PLATFORM;
    const spawnOne = () => spawn("bash", ["-c", script, "x", s.nm, HOST], { cwd: s.dir, env });
    const kids = [spawnOne(), spawnOne()];
    let out = "";
    for (const c of kids) c.stderr.on("data", (d) => (out += d));
    const codes = await Promise.all(kids.map((c) => new Promise((res) => c.on("close", res))));
    assert.deepEqual(codes, [0, 0], out);
    assert.deepEqual(list(s), [CONTAINER, HOST].sort(), "both platforms resident");
    assert.ok(!readdirSync(join(s.nm, "@esbuild")).some((e) => e.startsWith(".nd-stage-")), "no staging directory left behind");
    assert.equal(JSON.parse(readFileSync(join(s.nm, "@esbuild", CONTAINER, "package.json"), "utf8")).version, "0.28.2");
  } finally {
    s.cleanup();
  }
});

test("a lock left by an interrupted repair is stolen, not waited on forever", async () => {
  const s = sandbox({ platforms: [CONTAINER] });
  try {
    const lock = join(s.nm, "@esbuild", `.nd-lock-${HOST}`);
    const stage = join(s.nm, "@esbuild", `.nd-stage-${HOST}.999`);
    mkdirSync(join(stage, "bin"), { recursive: true });
    writeFileSync(join(stage, "bin", "esbuild"), "#!/bin/sh\nexit 0\n");
    writeFileSync(join(stage, "package.json"), JSON.stringify({ version: "0.28.2" }));
    mkdirSync(lock);
    writeFileSync(join(lock, "at"), String(Math.floor(Date.now() / 1000) - 3600));
    const r = run(s, 'nd_require_host_platform "$1" "$2" bin/tui.sh', { ND_LOCK_BUDGET_DS: "5" });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(list(s), [CONTAINER, HOST].sort(), "the repair completes despite the abandoned lock");
    assert.ok(!readdirSync(join(s.nm, "@esbuild")).some((e) => e.startsWith(".nd-")), "no lock or staging residue survives");
  } finally {
    s.cleanup();
  }
});

test("a fresh lock is respected even though the reader could steal a stale one", () => {
  const s = sandbox({ platforms: [CONTAINER] });
  try {
    const lock = join(s.nm, "@esbuild", `.nd-lock-${HOST}`);
    mkdirSync(lock);
    writeFileSync(join(lock, "at"), String(Math.floor(Date.now() / 1000)));
    const r = run(s, 'nd_require_host_platform "$1" "$2" bin/tui.sh', { ND_LOCK_BUDGET_DS: "3" });
    assert.equal(r.status, 1, "a live holder is not overrun");
    assert.match(r.stderr, new RegExp(`could not add @esbuild/${HOST}`));
    assert.ok(!existsSync(join(s.nm, "@esbuild", HOST)), "nothing published under a live lock");
  } finally {
    s.cleanup();
  }
});

test("a publisher waits on the tree lock instead of clobbering a peer", async () => {
  const s = sandbox({ platforms: [CONTAINER] });
  try {
    const lock = join(s.nm, "@esbuild", `.nd-lock-${HOST}`);
    mkdirSync(lock);
    const env = { ...process.env, ND, PATH: `${s.stub}:${process.env.PATH}`, NPM_LOG: s.npmLog, DOCKER_LOG: s.dockerLog };
    const child = spawn("bash", ["-c", 'source "$ND" && nd_ensure "$1" darwin-arm64 bin/tui.sh', "x", s.nm], { cwd: s.dir, env });
    let out = "";
    child.stderr.on("data", (d) => (out += d));
    const done = new Promise((res) => child.on("close", (code) => res(code)));
    await new Promise((r) => setTimeout(r, 400));
    assert.ok(!existsSync(join(s.nm, "@esbuild", HOST)), "a locked tree is not published under the holder");
    rmSync(lock, { recursive: true, force: true });
    const code = await done;
    assert.equal(code, 0, out);
    assert.deepEqual(list(s), [CONTAINER, HOST].sort());
  } finally {
    s.cleanup();
  }
});

test("nd_bounded kills a wedged child instead of waiting forever", () => {
  const s = sandbox({ platforms: [HOST, CONTAINER] });
  try {
    const t0 = Date.now();
    const r = run(s, "nd_bounded 5 sleep 30");
    assert.equal(r.status, 124, "a child past its budget is reported as a timeout");
    assert.ok(Date.now() - t0 < 5000, "and the caller is released quickly");
    assert.equal(run(s, "nd_bounded 50 true").status, 0, "a fast child's status passes through");
    assert.equal(run(s, 'nd_bounded 50 bash -c "exit 3"').status, 3, "a failing child's status passes through unaltered");
  } finally {
    s.cleanup();
  }
});

test("a wedged docker probe falls back to the host arch instead of freezing the launch", () => {
  const s = sandbox({ platforms: [HOST, CONTAINER] });
  try {
    writeFileSync(join(s.stub, "docker"), "#!/usr/bin/env bash\nsleep 30\n");
    const r = run(s, "nd_container_platform", { ND_DOCKER_BUDGET_DS: "5" });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), `linux-${process.arch}`);
  } finally {
    s.cleanup();
  }
});

test("a wedged npm is bounded too: the refusal still arrives, the tree is intact", () => {
  const s = sandbox({ platforms: [CONTAINER] });
  try {
    writeFileSync(join(s.stub, "npm"), "#!/usr/bin/env bash\nsleep 30\n");
    const t0 = Date.now();
    const r = run(s, 'nd_require_host_platform "$1" "$2" bin/tui.sh', { ND_NPM_BUDGET_DS: "5" });
    assert.equal(r.status, 1, r.stderr);
    assert.ok(Date.now() - t0 < 8000, "bounded, not frozen");
    assert.match(r.stderr, new RegExp(`could not add @esbuild/${HOST}`));
    assert.deepEqual(list(s), [CONTAINER], "the reading platform survives");
  } finally {
    s.cleanup();
  }
});

test("a failed fetch dies loudly, names the by-hand command, and leaves the existing tree intact", () => {
  const s = sandbox({ platforms: [CONTAINER], npmBody: '#!/usr/bin/env bash\nprintf "%s\\n" "$*" >> "$NPM_LOG"\necho "npm error EAI_AGAIN registry unreachable" >&2\nexit 1\n' });
  try {
    const r = run(s, 'nd_require_host_platform "$1" "$2" bin/tui.sh');
    assert.equal(r.status, 1);
    assert.match(r.stderr, new RegExp(`could not add @esbuild/${HOST}`));
    assert.match(r.stderr, /Nothing was removed/);
    assert.match(r.stderr, new RegExp(`npm install --no-save --force --ignore-scripts @esbuild/${HOST}@0\\.28\\.2`), "the exact host-side re-run");
    assert.match(r.stderr, /npm error EAI_AGAIN registry unreachable/, "npm's own tail is the only diagnostic");
    assert.doesNotMatch(r.stderr, /installer step failed/, "the explicit die owns the failure");
    assert.deepEqual(list(s), [CONTAINER], "the reading platform's package is untouched");
  } finally {
    s.cleanup();
  }
});

test("the refusal never nukes the tree: no rm -rf of node_modules, only of its own target", () => {
  const src = readFileSync(ND, "utf8");
  assert.doesNotMatch(src, /^\s*rm -rf [^\n]*\$nm\/?(?=\s|$)/m, "the whole tree is never removed to flip a platform");
  assert.doesNotMatch(src, /^\s*npm ci/m, "repair is one package, not a full reinstall");
  assert.match(src, /mv "\$dest" "\$old"/, "the replaced platform is renamed aside, not deleted in place");
  assert.match(src, /\.nd-stage-/, "the publish is staged, never copied into the live directory");
  assert.match(src, /\.nd-lock-/, "publishers serialize on a lock, so peers adopt instead of clobbering");
});

test("#178 the die stays silent under the installer's armed ERR trap", () => {
  const s = sandbox({ platforms: [CONTAINER], npmBody: "#!/usr/bin/env bash\nexit 1\n" });
  try {
    const dir = mkdtempSync(join(tmpdir(), "ndrepair-et-"));
    const script = join(dir, "fixture.sh");
    writeFileSync(
      script,
      [
        "set -euo pipefail",
        `ND="${ND}"`,
        `ET="${ERRTRAP}"`,
        'source "$ET"',
        "errtrap_install",
        'source "$ND"',
        'errtrap_phase "repo dependencies"',
        'nd_require_host_platform "$1" "$2" bin/init-repo.sh',
      ].join("\n"),
    );
    const env = { ...process.env, PATH: `${s.stub}:${process.env.PATH}`, NPM_LOG: s.npmLog, DOCKER_LOG: s.dockerLog };
    const r = spawnSync("bash", [script, s.nm, HOST], { encoding: "utf8", cwd: s.dir, env });
    rmSync(dir, { recursive: true, force: true });
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /bin\/init-repo\.sh: could not add @esbuild\/darwin-arm64/);
    assert.doesNotMatch(r.stderr, /installer step failed/, "the die owns the report — the ERR trap stays silent");
  } finally {
    s.cleanup();
  }
});

test("the shared preflight runs the guard before any launcher execs a runner", () => {
  const lib = readFileSync(resolve(ROOT, "bin", "lib", "launcherlib.sh"), "utf8");
  const guard = lib.indexOf("nd_require_host_platform node_modules");
  assert.ok(guard > 0, "launcherlib.sh must call the guard");
  for (const tpl of ["tui.sh.tpl", "afk.sh.tpl"]) {
    const src = readFileSync(resolve(ROOT, "bin", "lib", "tpl", tpl), "utf8");
    const pre = src.indexOf("launcher_preflight\n");
    assert.ok(pre > 0, `${tpl} must call the shared preflight`);
    const exec = src.indexOf("npx @ai-hero/sandcastle");
    if (exec > 0) assert.ok(pre < exec, `${tpl}: preflight must precede the runner exec`);
  }
  const installer = readFileSync(resolve(ROOT, "bin", "init-repo.sh"), "utf8");
  assert.match(installer, /nd_require_host_platform node_modules/);
  assert.doesNotMatch(installer, /nd_repair/);
  assert.match(
    readFileSync(resolve(ROOT, "bin", "lib", "shipmanifest.sh"), "utf8"),
    /"bin\/lib\/nodedeps\.sh"/,
    "shipped next to the launchers",
  );
});
