import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { fakeBinary } from "../../../harness/lib/fakebinary.mjs";
import { join } from "node:path";
import {
  CONTAINER,
  HOST,
  ND,
  VER,
  cacheBin,
  cacheRoot,
  list,
  ndRun,
  stubSandbox,
  esbuildTree,
  withBinary,
} from "./nodedeps-fixture.mjs";

test("both platforms present: no fetch, no mutation, ESBUILD_BINARY_PATH exported to the package binary", () => {
  const s = stubSandbox({ platforms: [HOST, CONTAINER] });
  try {
    const r = ndRun(s, 'nd_require_host_platform "$1" "$2" bin/tui.sh; printf \'%s\' "$ESBUILD_BINARY_PATH"');
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.curlCalls, [], "an already-valid tree must never touch the network");
    assert.deepEqual(list(s), [CONTAINER, HOST].sort(), "nothing removed, nothing added");
    assert.equal(r.stdout, join(s.nm, "@esbuild", HOST, "bin", "esbuild"), "the host reads its own package binary");
  } finally {
    s.cleanup();
  }
});

test("the host package was pruned by a container-side npm ci: the cache resolves it, no fetch", () => {
  const s = stubSandbox({ platforms: [CONTAINER] });
  try {
    mkdirSync(join(cacheRoot(s), VER, HOST, "bin"), { recursive: true });
    writeFileSync(cacheBin(s, HOST), fakeBinary(HOST));
    chmodSync(cacheBin(s, HOST), 0o755);
    const r = ndRun(s, 'nd_require_host_platform "$1" "$2" bin/tui.sh; printf \'%s\' "$ESBUILD_BINARY_PATH"');
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.curlCalls, [], "the cache is the fetch's whole point");
    assert.equal(r.stdout, cacheBin(s, HOST), "the host reads the cached binary when its package is gone");
    assert.deepEqual(list(s), [CONTAINER], "node_modules is never rewritten to flip a platform");
  } finally {
    s.cleanup();
  }
});

test("a stale platform package is not trusted — the binary and its version move together", () => {
  const s = stubSandbox({ platforms: [CONTAINER, HOST] });
  try {
    withBinary(s.nm, HOST, "0.27.0");
    mkdirSync(join(cacheRoot(s), VER, HOST, "bin"), { recursive: true });
    writeFileSync(cacheBin(s, HOST), fakeBinary(HOST));
    chmodSync(cacheBin(s, HOST), 0o755);
    const r = ndRun(s, 'nd_require_host_platform "$1" "$2" bin/tui.sh; printf \'%s\' "$ESBUILD_BINARY_PATH"');
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.curlCalls, [], "the version-keyed cache satisfies the guard");
    assert.equal(r.stdout, cacheBin(s, HOST), "the stale package loses to the version-verified cache");
    assert.equal(JSON.parse(readFileSync(join(s.nm, "@esbuild", HOST, "package.json"), "utf8")).version, "0.27.0", "nothing is deleted on the way to a valid binary");
  } finally {
    s.cleanup();
  }
});

test("no esbuild in node_modules at all: the installer's job, not a launch blocker", () => {
  const s = stubSandbox({ platforms: [], withEsbuild: false, dockerArch: "aarch64" });
  try {
    const r = ndRun(s, 'nd_require_host_platform "$1" "$2" bin/tui.sh');
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.curlCalls, []);
    assert.deepEqual(r.dockerCalls, [], "no toolchain probe before there is a tree to judge");
  } finally {
    s.cleanup();
  }
});

test("a missing platform binary is a refusal that names the host-side remedy — nothing is downloaded or changed", () => {
  const s = stubSandbox({ platforms: [CONTAINER] });
  try {
    const r = ndRun(s, 'nd_require_host_platform "$1" "$2" bin/tui.sh');
    assert.equal(r.status, 1);
    assert.match(r.stderr, new RegExp(`no @esbuild/${HOST}@${VER} binary in the esbuild cache or node_modules, and the run never downloads one`));
    assert.match(r.stderr, new RegExp(`safeinstall.sh host install --no-save --force --ignore-scripts @esbuild/${HOST}@${VER}`), "the host-side by-hand remedy");
    assert.deepEqual(r.curlCalls, [], "curl is never called");
    assert.ok(!existsSync(cacheRoot(s)), "no cache is created");
    assert.deepEqual(list(s), [CONTAINER], "the tree is untouched");
  } finally {
    s.cleanup();
  }
});

test("a cache entry for the wrong version never satisfies the version esbuild pins", () => {
  const s = stubSandbox({ platforms: [CONTAINER] });
  try {
    const oldVer = "0.27.0";
    mkdirSync(join(cacheRoot(s), oldVer, HOST, "bin"), { recursive: true });
    writeFileSync(join(cacheRoot(s), oldVer, HOST, "bin", "esbuild"), fakeBinary(HOST));
    chmodSync(join(cacheRoot(s), oldVer, HOST, "bin", "esbuild"), 0o755);
    const r = ndRun(s, 'nd_require_host_platform "$1" "$2" bin/tui.sh');
    assert.equal(r.status, 1);
    assert.deepEqual(r.curlCalls, []);
  } finally {
    s.cleanup();
  }
});

test("ND_CACHE_DIR overrides the cache root (an operator relocating the cache)", () => {
  const s = stubSandbox({ platforms: [CONTAINER] });
  try {
    const alt = join(s.dir, "alt-cache");
    mkdirSync(join(alt, VER, HOST, "bin"), { recursive: true });
    writeFileSync(join(alt, VER, HOST, "bin", "esbuild"), fakeBinary(HOST));
    chmodSync(join(alt, VER, HOST, "bin", "esbuild"), 0o755);
    const r = ndRun(s, 'nd_require_host_platform "$1" "$2" bin/tui.sh', { ND_CACHE_DIR: alt });
    assert.equal(r.status, 0, r.stderr);
  } finally {
    s.cleanup();
  }
});

test("the module carries no download: no curl, no npm, no rm -rf of node_modules", () => {
  const src = readFileSync(ND, "utf8");
  assert.doesNotMatch(src, /rm -rf "\$nm/, "the shared tree is never removed to flip a platform");
  assert.doesNotMatch(src, /curl/, "the esbuild fetch is gone from the run path");
  assert.doesNotMatch(src, /^\s*npm\s/m);
});

test("an unreachable daemon falls back to the host architecture, never a bogus platform", () => {
  const s = stubSandbox({ platforms: [HOST], dockerArch: "" });
  try {
    const r = ndRun(s, "nd_container_platform");
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), `linux-${process.arch}`, "the VM shares the host CPU arch by default");
  } finally {
    s.cleanup();
  }
});

test("RPI_CONTAINER_PLATFORM overrides the daemon probe (an emulated VM)", () => {
  const s = stubSandbox({ platforms: [HOST], dockerArch: "aarch64" });
  try {
    const r = ndRun(s, "nd_container_platform", { RPI_CONTAINER_PLATFORM: "linux-x64" });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "linux-x64");
    assert.deepEqual(r.dockerCalls, [], "no probe when the operator pinned the platform");
  } finally {
    s.cleanup();
  }
});

test("nd_bounded kills a wedged child instead of waiting forever", () => {
  const s = stubSandbox({ platforms: [HOST, CONTAINER] });
  try {
    const r = ndRun(s, "nd_bounded 5 sleep 30");
    assert.equal(r.status, 124, "a child past its budget is reported as a timeout");
    assert.equal(ndRun(s, "nd_bounded 50 true").status, 0, "a fast child's status passes through");
    assert.equal(ndRun(s, 'nd_bounded 50 bash -c "exit 3"').status, 3, "a failing child's status passes through unaltered");
  } finally {
    s.cleanup();
  }
});

test("a wedged docker probe falls back to the host arch instead of freezing the launch", () => {
  const s = stubSandbox({ platforms: [HOST, CONTAINER] });
  try {
    writeFileSync(join(s.stub, "docker"), "#!/usr/bin/env bash\nsleep 30\n");
    const r = ndRun(s, "nd_container_platform", { ND_DOCKER_BUDGET_DS: "5" });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), `linux-${process.arch}`);
  } finally {
    s.cleanup();
  }
});

