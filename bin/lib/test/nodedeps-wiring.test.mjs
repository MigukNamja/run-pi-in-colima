import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ROOT } from "./nodedeps-fixture.mjs";

test("the shared preflight runs the guard before any launcher execs a runner", () => {
  const lib = readFileSync(resolve(ROOT, "bin", "lib", "launcherlib.sh"), "utf8");
  const guard = lib.indexOf("nd_require_host_platform node_modules");
  assert.ok(guard > 0, "launcherlib.sh must call the guard");
  for (const tpl of ["tui.sh.tpl", "afk.sh.tpl"]) {
    const src = readFileSync(resolve(ROOT, "bin", "lib", "slice", "tpl", tpl), "utf8");
    const pre = src.indexOf("launcher_preflight\n");
    assert.ok(pre > 0, `${tpl} must call the shared preflight`);
    const exec = src.indexOf("npx @ai-hero/sandcastle");
    if (exec > 0) assert.ok(pre < exec, `${tpl}: preflight must precede the runner exec`);
  }
  const repodeps = readFileSync(resolve(ROOT, "bin", "lib", "initrepolib", "repodeps.sh"), "utf8");
  assert.match(repodeps, /nd_require_host_platform node_modules/);
  assert.doesNotMatch(repodeps, /nd_repair/);
  assert.match(
    readFileSync(resolve(ROOT, "bin", "lib", "slice", "shipmanifest.sh"), "utf8"),
    /"bin\/lib\/nodedeps\.sh"/,
    "shipped next to the launchers",
  );
});

test("the container's entrypoint resolves ESBUILD_BINARY_PATH the same way the host gate does", () => {
  const ep = readFileSync(resolve(ROOT, "bin", "lib", "slice", "tpl", "entrypoint.sh.tpl"), "utf8");
  const exec = ep.indexOf('exec "$@"');
  assert.ok(exec > 0, "the entrypoint must exec its command");
  const block = ep.slice(0, exec);
  assert.match(block, /export ESBUILD_BINARY_PATH/, "the container runtime gets the env at the gate, not from the host");
  assert.match(block, /esbuild\/package\.json/, "the version is read from the tree's own esbuild package");
  assert.match(block, /esbuild-cache\/\$ESBUILD_VER\/linux-\$ESBUILD_ARCH/, "the cache is preferred, keyed by the version esbuild pins");
  assert.match(block, /node_modules\/@esbuild\/linux-\$ESBUILD_ARCH/, "the npm-installed package is the fallback");
  assert.ok(block.lastIndexOf("esbuild-cache") < exec, "the resolution runs before exec, so every container process inherits it");
});

