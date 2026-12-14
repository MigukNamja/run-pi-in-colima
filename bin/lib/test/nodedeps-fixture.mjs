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
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

/**
 * Seam: #564 (was #138/#272/#316/#508) — node_modules is ONE tree read by TWO
 * runtimes (the macOS host and the linux container) through the sandbox bind
 * mount, but it no longer has to carry a native esbuild binary per reading
 * platform. Every launch gate resolves ESBUILD_BINARY_PATH per runtime: from
 * the npm-installed platform package when it is present and version-valid,
 * else from the version-keyed cache in .sandcastle/esbuild-cache that the
 * gate refuses with a remedy when neither exists. Nothing is downloaded on the launch path; the
 * cache dir is named for the version node_modules/esbuild pins, so a stale
 * vendored binary cannot outlive a version bump.
 */

export const ROOT = resolve(import.meta.dirname, "..", "..", "..");
export const ND = resolve(ROOT, "bin", "lib", "nodedeps.sh");
export const ERRTRAP = resolve(ROOT, "bin", "lib", "errtrap.sh");
export const HOST = "darwin-arm64";
export const CONTAINER = "linux-arm64";
export const VER = "0.28.2";
export const TMP = realpathSync(tmpdir());
export const REGISTRY_TGZ = (plat, version = VER) => `https://registry.npmjs.org/@esbuild/${plat}/-/${plat}-${version}.tgz`;

export function esbuildTree(platforms, { withEsbuild = true } = {}) {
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
        [`node_modules/@esbuild/${HOST}`]: { version: VER, resolved: REGISTRY_TGZ(HOST), integrity: "sha512-fixture" },
        [`node_modules/@esbuild/${CONTAINER}`]: { version: VER, resolved: REGISTRY_TGZ(CONTAINER), integrity: "sha512-fixture" },
      },
    }),
  );
  platforms.forEach((p) => withBinary(nm, p));
  return { dir, nm, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

export function withBinary(nm, plat, version = VER) {
  mkdirSync(join(nm, "@esbuild", plat, "bin"), { recursive: true });
  writeFileSync(join(nm, "@esbuild", plat, "bin", "esbuild"), fakeBinary(plat));
  writeFileSync(join(nm, "@esbuild", plat, "package.json"), JSON.stringify({ name: `@esbuild/${plat}`, version }));
}

export const cacheRoot = (s) => join(s.dir, ".sandcastle", "esbuild-cache");
export const cacheBin = (s, plat, version = VER) => join(cacheRoot(s), version, plat, "bin", "esbuild");

export function stubSandbox({ platforms, withEsbuild = true, dockerArch = "aarch64", curlBody = null, tgz = null } = {}) {
  const t = esbuildTree(platforms, { withEsbuild });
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

export function ndRun(s, script, extraEnv = {}) {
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

export function list(s) {
  const dir = join(s.nm, "@esbuild");
  return existsSync(dir) ? readdirSync(dir).sort() : [];
}
