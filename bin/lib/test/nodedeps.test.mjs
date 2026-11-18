import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fakeBinary } from "../../../harness/lib/fakebinary.mjs";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

/**
 * Seam: #564 (was #138/#272/#316/#508) — node_modules is ONE tree read by TWO
 * runtimes (the macOS host and the linux container) through the sandbox bind
 * mount, but it no longer has to carry a native esbuild binary per reading
 * platform. Every launch gate resolves ESBUILD_BINARY_PATH per runtime: from
 * the npm-installed platform package when it is present and version-valid,
 * else from the version-keyed cache in .sandcastle/esbuild-cache that the
 * gate fetches once with one verified curl. npm is off the launch path; the
 * cache dir is named for the version node_modules/esbuild pins, so a stale
 * vendored binary cannot outlive a version bump.
 */

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const ND = resolve(ROOT, "bin", "lib", "nodedeps.sh");
const ERRTRAP = resolve(ROOT, "bin", "lib", "errtrap.sh");
const HOST = "darwin-arm64";
const CONTAINER = "linux-arm64";
const VER = "0.28.2";
const TMP = realpathSync(tmpdir());
const REGISTRY_TGZ = (plat, version = VER) => `https://registry.npmjs.org/@esbuild/${plat}/-/${plat}-${version}.tgz`;

function buildTgz(dir, version = VER, plat = CONTAINER) {
  const stage = join(dir, `pkgstage-${plat}`);
  mkdirSync(join(stage, "package", "bin"), { recursive: true });
  writeFileSync(join(stage, "package", "bin", "esbuild"), fakeBinary(plat));
  writeFileSync(join(stage, "package", "package.json"), JSON.stringify({ name: "@esbuild/fake", version }));
  chmodSync(join(stage, "package", "bin", "esbuild"), 0o755);
  const out = join(dir, `${plat}.tgz`);
  const r = spawnSync("bash", ["-c", `tar -czf "$1" -C "$2" package`, "tgz", out, stage], { encoding: "utf8" });
  assert.equal(r.status, 0, `fixture tarball build failed: ${r.stderr}`);
  const integrity = "sha512-" + createHash("sha512").update(readFileSync(out)).digest("base64");
  return { tgz: out, integrity };
}

const FIXTURE_TGZ = ((dir) => {
  const integrities = { [HOST]: buildTgz(dir, VER, HOST).integrity, [CONTAINER]: buildTgz(dir, VER, CONTAINER).integrity };
  return { tgz: dir, integrity: "fixture", integrities, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
})(mkdtempSync(join(TMP, "nodedeps-tgz-")));

function tree(platforms, { withEsbuild = true, integrity = "sha512-fixture" } = {}) {
  const dir = mkdtempSync(join(TMP, "nodedeps-"));
  const nm = join(dir, "node_modules");
  mkdirSync(nm, { recursive: true });
  if (withEsbuild) {
    mkdirSync(join(nm, "esbuild"));
    writeFileSync(join(nm, "esbuild", "package.json"), JSON.stringify({ optionalDependencies: { [`@esbuild/${HOST}`]: `^${VER}`, [`@esbuild/${CONTAINER}`]: `^${VER}` } }));
  }
  writeFileSync(
    join(dir, "package-lock.json"),
    JSON.stringify({
      packages: {
        [`node_modules/@esbuild/${HOST}`]: { version: VER, resolved: REGISTRY_TGZ(HOST), integrity: integrity === "fixture" ? FIXTURE_TGZ.integrities[HOST] : integrity },
        [`node_modules/@esbuild/${CONTAINER}`]: { version: VER, resolved: REGISTRY_TGZ(CONTAINER), integrity: integrity === "fixture" ? FIXTURE_TGZ.integrities[CONTAINER] : integrity },
      },
    }),
  );
  platforms.forEach((p) => withBinary(nm, p));
  return { dir, nm, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function withBinary(nm, plat, version = VER) {
  mkdirSync(join(nm, "@esbuild", plat, "bin"), { recursive: true });
  writeFileSync(join(nm, "@esbuild", plat, "bin", "esbuild"), fakeBinary(plat));
  writeFileSync(join(nm, "@esbuild", plat, "package.json"), JSON.stringify({ name: `@esbuild/${plat}`, version }));
}

const cacheRoot = (s) => join(s.dir, ".sandcastle", "esbuild-cache");
const cacheBin = (s, plat, version = VER) => join(cacheRoot(s), version, plat, "bin", "esbuild");

function sandbox({ platforms, withEsbuild = true, dockerArch = "aarch64", curlBody = null, tgz = null, integrity = "sha512-fixture" } = {}) {
  const t = tree(platforms, { withEsbuild, integrity });
  const stub = join(t.dir, "stub");
  mkdirSync(stub, { recursive: true });
  writeFileSync(join(stub, "docker"), `#!/usr/bin/env bash\n[ "$1" = info ] || exit 1\nprintf '%s\\n' "${dockerArch}"\nprintf '%s\\n' "$*" >> "$DOCKER_LOG"\n`);
  writeFileSync(
    join(stub, "curl"),
    curlBody ??
      [
        "#!/usr/bin/env bash",
        'printf "%s\\n" "$*" >> "$CURL_LOG"',
        'out=""',
        'prev=""',
        'for a in "$@"; do [ "$prev" = "-o" ] && out="$a"; prev="$a"; done',
        '[ -n "$out" ] || exit 1',
        'if [ -d "$CURL_TGZ" ]; then case "$*" in *linux-*) f="$CURL_TGZ/linux-arm64.tgz";; *) f="$CURL_TGZ/darwin-arm64.tgz";; esac; else f="$CURL_TGZ"; fi; cp "$f" "$out"',
        "exit 0",
      ].join("\n"),
  );
  ["docker", "curl"].forEach((s) => chmodSync(join(stub, s), 0o755));
  return {
    ...t,
    curlLog: join(t.dir, "curl.log"),
    dockerLog: join(t.dir, "docker.log"),
    curlTgz: tgz,
    stub,
    cleanup: t.cleanup,
  };
}

function run(s, script, extraEnv = {}) {
  const env = {
    ...process.env,
    ND,
    PATH: `${s.stub}:${process.env.PATH}`,
    CURL_LOG: s.curlLog,
    DOCKER_LOG: s.dockerLog,
    CURL_TGZ: s.curlTgz ?? "",
  };
  delete env.RPI_CONTAINER_PLATFORM;
  delete env.ESBUILD_BINARY_PATH;
  delete env.ND_CACHE_DIR;
  Object.assign(env, extraEnv);
  const r = spawnSync("bash", ["-c", 'source "$ND" && ' + script, "x", s.nm, HOST, "bin/tui.sh"], { encoding: "utf8", cwd: s.dir, env });
  const read = (p) => (existsSync(p) ? readFileSync(p, "utf8") : "");
  return {
    ...r,
    curlCalls: read(s.curlLog).trim().split("\n").filter(Boolean),
    dockerCalls: read(s.dockerLog).trim().split("\n").filter(Boolean),
  };
}

function list(s) {
  const dir = join(s.nm, "@esbuild");
  return existsSync(dir) ? readdirSync(dir).sort() : [];
}

test("both platforms present: no fetch, no mutation, ESBUILD_BINARY_PATH exported to the package binary", () => {
  const s = sandbox({ platforms: [HOST, CONTAINER] });
  try {
    const r = run(s, 'nd_require_host_platform "$1" "$2" bin/tui.sh; printf \'%s\' "$ESBUILD_BINARY_PATH"');
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.curlCalls, [], "an already-valid tree must never touch the network");
    assert.deepEqual(list(s), [CONTAINER, HOST].sort(), "nothing removed, nothing added");
    assert.equal(r.stdout, join(s.nm, "@esbuild", HOST, "bin", "esbuild"), "the host reads its own package binary");
  } finally {
    s.cleanup();
  }
});

test("only the container platform missing: one verified curl lands it in the version-keyed cache, npm is not invoked", () => {
  const s = sandbox({ platforms: [CONTAINER], integrity: FIXTURE_TGZ.integrity });
  s.curlTgz = FIXTURE_TGZ.tgz;
  try {
    assert.ok(!existsSync(join(s.nm, "@esbuild", HOST, "bin", "esbuild")), "precondition: host package absent");
    const r = run(s, 'nd_require_host_platform "$1" "$2" bin/tui.sh; printf \'%s\' "$ESBUILD_BINARY_PATH"');
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.curlCalls.length, 1, "one fetch, not an npm install");
    assert.match(r.curlCalls[0], new RegExp(REGISTRY_TGZ(HOST).replace(/[/.]/g, "\\$&")), "the URL is the lockfile's resolved tarball");
    assert.ok(existsSync(cacheBin(s, HOST)), "the cache is populated under the version it was verified for");
    assert.equal(JSON.parse(readFileSync(join(cacheRoot(s), VER, HOST, "package.json"), "utf8")).version, VER, "the cache carries the platform package shape");
    assert.equal(r.stdout, cacheBin(s, HOST), "the host reads the just-fetched cache binary (its package is absent)");
    assert.match(r.stderr, new RegExp(`fetching it once into .*esbuild-cache`), "the announce names the cache");
    assert.match(r.stderr, new RegExp(`no esbuild binary for ${HOST}@${VER}`));
    assert.doesNotMatch(r.stderr, /npm (install|ci)/, "npm is off the launch path");
  } finally {
    s.cleanup();
  }
});

test("the host package was pruned by a container-side npm ci: the cache resolves it, no fetch", () => {
  const s = sandbox({ platforms: [CONTAINER] });
  s.curlTgz = FIXTURE_TGZ.tgz;
  try {
    mkdirSync(join(cacheRoot(s), VER, HOST, "bin"), { recursive: true });
    writeFileSync(cacheBin(s, HOST), fakeBinary(HOST));
    chmodSync(cacheBin(s, HOST), 0o755);
    const r = run(s, 'nd_require_host_platform "$1" "$2" bin/tui.sh; printf \'%s\' "$ESBUILD_BINARY_PATH"');
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.curlCalls, [], "the cache is the fetch's whole point");
    assert.equal(r.stdout, cacheBin(s, HOST), "the host reads the cached binary when its package is gone");
    assert.deepEqual(list(s), [CONTAINER], "node_modules is never rewritten to flip a platform");
  } finally {
    s.cleanup();
  }
});

test("a stale platform package is not trusted — the binary and its version move together", () => {
  const s = sandbox({ platforms: [CONTAINER, HOST] });
  s.curlTgz = FIXTURE_TGZ.tgz;
  try {
    withBinary(s.nm, HOST, "0.27.0");
    mkdirSync(join(cacheRoot(s), VER, HOST, "bin"), { recursive: true });
    writeFileSync(cacheBin(s, HOST), fakeBinary(HOST));
    chmodSync(cacheBin(s, HOST), 0o755);
    const r = run(s, 'nd_require_host_platform "$1" "$2" bin/tui.sh; printf \'%s\' "$ESBUILD_BINARY_PATH"');
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.curlCalls, [], "the version-keyed cache satisfies the guard");
    assert.equal(r.stdout, cacheBin(s, HOST), "the stale package loses to the version-verified cache");
    assert.equal(JSON.parse(readFileSync(join(s.nm, "@esbuild", HOST, "package.json"), "utf8")).version, "0.27.0", "nothing is deleted on the way to a valid binary");
  } finally {
    s.cleanup();
  }
});

test("a cache entry for the wrong version is never picked — the fetch is keyed by the version esbuild pins", () => {
  const s = sandbox({ platforms: [CONTAINER], integrity: FIXTURE_TGZ.integrity });
  s.curlTgz = FIXTURE_TGZ.tgz;
  try {
    const oldVer = "0.27.0";
    mkdirSync(join(cacheRoot(s), oldVer, HOST, "bin"), { recursive: true });
    writeFileSync(join(cacheRoot(s), oldVer, HOST, "bin", "esbuild"), fakeBinary(HOST));
    chmodSync(join(cacheRoot(s), oldVer, HOST, "bin", "esbuild"), 0o755);
    const r = run(s, 'nd_require_host_platform "$1" "$2" bin/tui.sh');
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.curlCalls.length, 1, "the stale entry cannot serve the wanted version");
    assert.ok(existsSync(cacheBin(s, HOST)), "the wanted version is fetched alongside the old one");
    assert.ok(existsSync(join(cacheRoot(s), oldVer, HOST, "bin", "esbuild")), "old entries are left for other checkouts");
  } finally {
    s.cleanup();
  }
});

test("ND_CACHE_DIR overrides the cache root (an operator relocating the cache)", () => {
  const s = sandbox({ platforms: [CONTAINER], integrity: FIXTURE_TGZ.integrity });
  s.curlTgz = FIXTURE_TGZ.tgz;
  const alt = join(s.dir, "alt-cache");
  try {
    const r = run(s, 'nd_require_host_platform "$1" "$2" bin/tui.sh', { ND_CACHE_DIR: alt });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(existsSync(join(alt, VER, HOST, "bin", "esbuild")));
    assert.ok(!existsSync(cacheRoot(s)), "the default root stays untouched when overridden");
  } finally {
    s.cleanup();
  }
});

test("a failed fetch dies loudly, names the by-hand command, and leaves the tree and cache intact", () => {
  const s = sandbox({ platforms: [CONTAINER], curlBody: "#!/usr/bin/env bash\nprintf '%s\\n' \"$*\" >> \"$CURL_LOG\"\necho 'curl: (6) Could not resolve host: registry.npmjs.org' >&2\nexit 6\n" });
  try {
    const r = run(s, 'nd_require_host_platform "$1" "$2" bin/tui.sh');
    assert.equal(r.status, 1);
    assert.match(r.stderr, new RegExp(`could not fetch the @esbuild/${HOST}@${VER} binary into the esbuild cache`));
    assert.match(r.stderr, /Nothing was removed/);
    assert.match(r.stderr, new RegExp(`bash bin/lib/safeinstall.sh host install --no-save --force --ignore-scripts @esbuild/${HOST}@${VER}`), "the exact host-side by-hand fallback");
    assert.match(r.stderr, /Could not resolve host/, "curl's own tail is the only diagnostic");
    assert.ok(!existsSync(cacheBin(s, HOST)), "nothing half-fetched is published");
    assert.ok(!readdirSync(cacheRoot(s)).some((e) => e.startsWith(".fetch")), "no staging or log residue");
    assert.deepEqual(list(s), [CONTAINER], "the reading platform's package is untouched");
  } finally {
    s.cleanup();
  }
});

test("a tarball whose checksum does not match the lock is refused before anything is published", () => {
  const s = sandbox({ platforms: [CONTAINER] });
  s.curlTgz = FIXTURE_TGZ.tgz;
  try {
    const r = run(s, 'nd_require_host_platform "$1" "$2" bin/tui.sh');
    assert.equal(r.status, 1, "the fixture lock's integrity is a placeholder, so the real bytes must not pass");
    assert.match(r.stderr, /sha512 does not match package-lock.json's integrity/);
    assert.ok(!existsSync(cacheBin(s, HOST)), "the verified-for version dir never materializes");
    assert.deepEqual(list(s), [CONTAINER]);
  } finally {
    s.cleanup();
  }
});

test("a lock without an integrity entry is a refusal, not an unverified download", () => {
  const s = sandbox({ platforms: [CONTAINER] });
  const { tgz } = buildTgz(s.dir);
  s.curlTgz = tgz;
  try {
    writeFileSync(
      join(s.dir, "package-lock.json"),
      JSON.stringify({ packages: { [`node_modules/@esbuild/${HOST}`]: { version: VER }, [`node_modules/@esbuild/${CONTAINER}`]: { version: VER } } }),
    );
    const r = run(s, 'nd_require_host_platform "$1" "$2" bin/tui.sh');
    assert.equal(r.status, 1);
    assert.match(r.stderr, new RegExp(`package-lock.json carries no @esbuild/${HOST} entry`));
    assert.match(r.stderr, /cannot be verified against a known checksum/);
    assert.deepEqual(r.curlCalls, [], "no download happens without a checksum to verify against");
  } finally {
    s.cleanup();
  }
});

test("no esbuild in node_modules at all: the installer's job, not a launch blocker", () => {
  const s = sandbox({ platforms: [], withEsbuild: false, dockerArch: "aarch64" });
  try {
    const r = run(s, 'nd_require_host_platform "$1" "$2" bin/tui.sh');
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.curlCalls, []);
    assert.deepEqual(r.dockerCalls, [], "no toolchain probe before there is a tree to judge");
  } finally {
    s.cleanup();
  }
});

test("the container platform comes from the daemon, and a missing linux side is fetched too", () => {
  const s = sandbox({ platforms: [HOST], integrity: FIXTURE_TGZ.integrity });
  s.curlTgz = FIXTURE_TGZ.tgz;
  try {
    const r = run(s, 'nd_require_host_platform "$1" "$2" bin/tui.sh');
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.curlCalls.length, 1);
    assert.match(r.curlCalls[0], /linux-arm64/, "the container platform's tarball is what was fetched");
    assert.ok(existsSync(cacheBin(s, CONTAINER)));
    assert.ok(r.dockerCalls.length >= 1, "the container platform is read from docker info");
  } finally {
    s.cleanup();
  }
});

test("an unreachable daemon falls back to the host architecture, never a bogus platform", () => {
  const s = sandbox({ platforms: [HOST], dockerArch: "" });
  try {
    const r = run(s, "nd_container_platform");
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), `linux-${process.arch}`, "the VM shares the host CPU arch by default");
  } finally {
    s.cleanup();
  }
});

test("RPI_CONTAINER_PLATFORM overrides the daemon probe (an emulated VM)", () => {
  const s = sandbox({ platforms: [HOST], dockerArch: "aarch64" });
  try {
    const r = run(s, "nd_container_platform", { RPI_CONTAINER_PLATFORM: "linux-x64" });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "linux-x64");
    assert.deepEqual(r.dockerCalls, [], "no probe when the operator pinned the platform");
  } finally {
    s.cleanup();
  }
});

test("two concurrent repairs converge: both exit 0, one complete cache artifact, no staging residue", async () => {
  const s = sandbox({
    platforms: [HOST],
    integrity: FIXTURE_TGZ.integrity,
    curlBody: [
      "#!/usr/bin/env bash",
      'printf "%s\\n" "$*" >> "$CURL_LOG"',
      "sleep 0.3",
      'out=""',
      'prev=""',
      'for a in "$@"; do [ "$prev" = "-o" ] && out="$a"; prev="$a"; done',
      '[ -n "$out" ] || exit 1',
      'if [ -d "$CURL_TGZ" ]; then case "$*" in *linux-*) f="$CURL_TGZ/linux-arm64.tgz";; *) f="$CURL_TGZ/darwin-arm64.tgz";; esac; else f="$CURL_TGZ"; fi; cp "$f" "$out"',
      "exit 0",
    ].join("\n"),
  });
  s.curlTgz = FIXTURE_TGZ.tgz;
  try {
    const script = 'source "$ND" && nd_require_host_platform "$1" "$2" bin/tui.sh';
    const env = { ...process.env, ND, PATH: `${s.stub}:${process.env.PATH}`, CURL_LOG: s.curlLog, DOCKER_LOG: s.dockerLog, CURL_TGZ: FIXTURE_TGZ.tgz };
    delete env.RPI_CONTAINER_PLATFORM;
    delete env.ESBUILD_BINARY_PATH;
    const spawnOne = () => spawn("bash", ["-c", script, "x", s.nm, HOST], { cwd: s.dir, env });
    const kids = [spawnOne(), spawnOne()];
    let out = "";
    for (const c of kids) c.stderr.on("data", (d) => (out += d));
    const codes = await Promise.all(kids.map((c) => new Promise((res) => c.on("close", res))));
    assert.deepEqual(codes, [0, 0], out);
    assert.ok(existsSync(cacheBin(s, CONTAINER)), "one complete artifact is published (the linux side was what both fetched)");
    assert.ok(!readdirSync(cacheRoot(s)).some((e) => e.startsWith(".fetch")), "no staging directory left behind");
    assert.equal(JSON.parse(readFileSync(join(cacheRoot(s), VER, CONTAINER, "package.json"), "utf8")).version, VER);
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

test("a wedged curl is bounded too: the refusal still arrives, nothing is cached", () => {
  const s = sandbox({ platforms: [CONTAINER] });
  try {
    writeFileSync(join(s.stub, "curl"), "#!/usr/bin/env bash\nsleep 30\n");
    const t0 = Date.now();
    const r = run(s, 'nd_require_host_platform "$1" "$2" bin/tui.sh', { ND_FETCH_BUDGET_DS: "5" });
    assert.equal(r.status, 1, r.stderr);
    assert.ok(Date.now() - t0 < 8000, "bounded, not frozen");
    assert.match(r.stderr, new RegExp(`could not fetch the @esbuild/${HOST}@${VER}`));
    assert.ok(!existsSync(cacheBin(s, HOST)));
  } finally {
    s.cleanup();
  }
});

test("the refusal never nukes anything: no rm -rf of node_modules, the fetch is one verified curl into a version-keyed cache", () => {
  const src = readFileSync(ND, "utf8");
  assert.doesNotMatch(src, /rm -rf "\$nm/, "the shared tree is never removed to flip a platform");
  assert.doesNotMatch(src, /nd_bounded[^"]*\bnpm\b/, "npm is off the launch path — the fetch is curl");
  assert.doesNotMatch(src, /^\s*npm\s/m);
  assert.match(src, /nd_cache_root/, "the cache lives outside node_modules");
  assert.match(src, /--retry 2/, "the fetch retries transient failures before dying");
  assert.match(src, /sha512/, "every download is verified against the lockfile's integrity");
  assert.match(src, /\.fetch-stage-/, "the publish is staged, never copied into the live cache dir");
  assert.match(src, /mv "\$stage\/package" "\$dest"/, "the artifact is renamed into place atomically");
});

test("#178 the die stays silent under the installer's armed ERR trap", () => {
  const s = sandbox({ platforms: [CONTAINER], curlBody: "#!/usr/bin/env bash\nexit 1\n" });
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
    const env = { ...process.env, PATH: `${s.stub}:${process.env.PATH}`, CURL_LOG: s.curlLog, DOCKER_LOG: s.dockerLog, CURL_TGZ: "" };
    const r = spawnSync("bash", [script, s.nm, HOST], { encoding: "utf8", cwd: s.dir, env });
    rmSync(dir, { recursive: true, force: true });
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /bin\/init-repo\.sh: could not fetch the @esbuild\/darwin-arm64/);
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
  const repodeps = readFileSync(resolve(ROOT, "bin", "lib", "initrepolib", "repodeps.sh"), "utf8");
  assert.match(repodeps, /nd_require_host_platform node_modules/);
  assert.doesNotMatch(repodeps, /nd_repair/);
  assert.match(
    readFileSync(resolve(ROOT, "bin", "lib", "shipmanifest.sh"), "utf8"),
    /"bin\/lib\/nodedeps\.sh"/,
    "shipped next to the launchers",
  );
});

test("the container's entrypoint resolves ESBUILD_BINARY_PATH the same way the host gate does", () => {
  const ep = readFileSync(resolve(ROOT, "bin", "lib", "tpl", "entrypoint.sh.tpl"), "utf8");
  const exec = ep.indexOf('exec "$@"');
  assert.ok(exec > 0, "the entrypoint must exec its command");
  const block = ep.slice(0, exec);
  assert.match(block, /export ESBUILD_BINARY_PATH/, "the container runtime gets the env at the gate, not from the host");
  assert.match(block, /esbuild\/package\.json/, "the version is read from the tree's own esbuild package");
  assert.match(block, /esbuild-cache\/\$ESBUILD_VER\/linux-\$ESBUILD_ARCH/, "the cache is preferred, keyed by the version esbuild pins");
  assert.match(block, /node_modules\/@esbuild\/linux-\$ESBUILD_ARCH/, "the npm-installed package is the fallback");
  assert.ok(block.lastIndexOf("esbuild-cache") < exec, "the resolution runs before exec, so every container process inherits it");
});

after(() => FIXTURE_TGZ.cleanup());
