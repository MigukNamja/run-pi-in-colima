/**
 * Seam: .github/scripts/test/noegress-treebinary.test.mjs — the docker rung resolves the container
 * platform's esbuild binary from the mounted tree itself (#840), so a gate worktree
 * that holds only a fresh install still hands the container an ELF binary.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { wrapArgv } from "../../../.github/scripts/egress-deny.mjs";
import { treeContainerBinary } from "../../../.github/scripts/egresslib/containerbinary.mjs";
import { fakeBinary } from "../../../harness/lib/fakebinary.mjs";

const PLAT = "linux-arm64";
const VERSION = "0.28.2";

function put(path, bytes) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
}

function tree(fn) {
  const root = mkdtempSync(join(tmpdir(), "egress-tree-"));
  try {
    put(join(root, "node_modules", "esbuild", "package.json"), JSON.stringify({ name: "esbuild", version: VERSION, optionalDependencies: { [`@esbuild/${PLAT}`]: VERSION } }));
    return fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const cacheBin = (root, version = VERSION) => join(root, ".sandcastle", "esbuild-cache", version, PLAT, "bin", "esbuild");
const modulesBin = (root) => join(root, "node_modules", "@esbuild", PLAT, "bin", "esbuild");

test("#840: the version-pinned cache binary wins, then node_modules, and only an ELF counts", () => {
  tree((root) => {
    assert.equal(treeContainerBinary(root, PLAT), null, "an empty tree resolves nothing");
    put(modulesBin(root), fakeBinary("darwin-arm64"));
    assert.equal(treeContainerBinary(root, PLAT), null, "a Mach-O under the Linux package name is refused");
    put(modulesBin(root), fakeBinary(PLAT));
    assert.equal(treeContainerBinary(root, PLAT), modulesBin(root));
    put(cacheBin(root, "0.1.0"), fakeBinary(PLAT));
    assert.equal(treeContainerBinary(root, PLAT), modulesBin(root), "a cache entry for another version is never used");
    put(cacheBin(root), fakeBinary(PLAT));
    assert.equal(treeContainerBinary(root, PLAT), cacheBin(root));
    assert.equal(treeContainerBinary(root, null), null, "an unprobed platform resolves nothing");
  });
});

test("#840: the wrap forwards the tree's container binary even when the host env names none", () => {
  tree((root) => {
    put(cacheBin(root), fakeBinary(PLAT));
    const plan = { mode: "docker", mechanism: "docker", image: "sandcastle:run-pi-in-colima-afk", root, cwd: root, aliasMount: false, workdir: root, extraMount: null, shadows: [], containerName: "sandcastle-egress-9-ab", containerPlatform: PLAT, probe: {} };
    const flags = (env) => {
      const argv = wrapArgv(["node", "x.mjs"], plan, env);
      return argv.filter((a, i) => i > 0 && argv[i - 1] === "-e");
    };
    assert.ok(flags({}).includes(`ESBUILD_BINARY_PATH=${cacheBin(root)}`));
    assert.ok(flags({ ESBUILD_BINARY_PATH: "/Users/host/darwin-arm64/bin/esbuild" }).includes(`ESBUILD_BINARY_PATH=${cacheBin(root)}`), "a host value never outranks the tree's own binary");
    rmSync(cacheBin(root));
    assert.equal(flags({}).some((f) => f.startsWith("ESBUILD_BINARY_PATH=")), false, "no binary in the tree forwards nothing");
  });
});
