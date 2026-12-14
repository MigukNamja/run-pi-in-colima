import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { containerPlatform, stubPlatformPackage } from "../harness/lib/compatfarm.mjs";
import { ERA_MODEL_REF, FIXTURE, PIN, ROOT, SCAFFOLD, eraScaffoldFile } from "../harness/lib/compatenv.mjs";

test("the pinned fixture's era Dockerfiles bake models.json and predate the render stamp", () => {
  const eraDockerfile = eraScaffoldFile(".sandcastle/Dockerfile");
  assert.ok(
    eraDockerfile.includes("COPY models.json /home/agent/.pi/agent/models.json"),
    "the era interactive Dockerfile bakes models.json (the mounted-config shape came later)",
  );
  const eraDfa = eraScaffoldFile(".sandcastle/Dockerfile.afk");
  assert.ok(eraDfa.includes("COPY .sandcastle/models.json"), "the era AFK Dockerfile bakes models.json");
  assert.ok(!eraDockerfile.includes(["ADR", "0010"].join("-") + " render stamp"), "the era Dockerfile predates the render stamp");
  assert.ok(!eraDfa.includes(["ADR", "0010"].join("-") + " render stamp"), "the era Dockerfile.afk predates the render stamp");
});

test("the pinned fixture's era scaffold carries the untrack-migration inputs and no entrypoint", () => {
  const eraTui = eraScaffoldFile(".sandcastle/tui.mts");
  assert.ok(eraTui.includes(`const MODEL_REF = "${ERA_MODEL_REF}";`), "the era tui.mts carries the qualified baked MODEL_REF");
  assert.ok(!existsSync(join(SCAFFOLD, ".sandcastle", "entrypoint.sh")), "the era scaffold predates entrypoint.sh");
  assert.ok(existsSync(join(SCAFFOLD, ".sandcastle", "models.json")), "the era models.json is present for the untrack migration");
  assert.ok(existsSync(join(SCAFFOLD, ".sandcastle", "advisor.json")), "the era advisor.json is present for the untrack migration");
});

test("the pinned fixture's era launchers predate the launcherlib preflight, and its note names the pin", () => {
  const provenance = readFileSync(join(FIXTURE, "PROVENANCE.md"), "utf8");
  assert.ok(provenance.includes(PIN), "the provenance note must name the pin commit the suite materializes from");
  const eraAfkSh = eraScaffoldFile("bin/afk.sh");
  const eraTuiSh = eraScaffoldFile("bin/tui.sh");
  assert.ok(!eraAfkSh.includes("launcher_preflight"), "the era AFK launcher predates the launcherlib preflight");
  assert.ok(!eraTuiSh.includes("launcher_preflight"), "the era interactive launcher predates the launcherlib preflight");
});

test("a stubbed platform package with the lock's version satisfies the installer's gate, so no npm and no fetch is reached", () => {
  const work = mkdtempSync(join(tmpdir(), "compatrt-platstub-"));
  try {
    const nm = join(work, "node_modules");
    mkdirSync(join(nm, "@esbuild"), { recursive: true });
    symlinkSync(join(ROOT, "node_modules", "esbuild"), join(nm, "esbuild"));
    const plat = containerPlatform().plat === "linux-x64" ? "linux-arm64" : "linux-x64";
    const versions = JSON.parse(readFileSync(join(ROOT, "node_modules", "esbuild", "package.json"), "utf8")).optionalDependencies;
    for (const p of [plat, containerPlatform().plat]) stubPlatformPackage(join(nm, "@esbuild", p), p, versions[`@esbuild/${p}`]);
    const pathDir = join(work, "path");
    mkdirSync(pathDir);
    writeFileSync(join(pathDir, "npm"), '#!/bin/sh\nprintf "npm neutralized: the offline harness must not invoke npm\\n" >&2\nexit 127\n');
    for (const shim of ["npm"]) chmodSync(join(pathDir, shim), 0o755);
    const r = spawnSync(
      "bash",
      ["-c", `set -euo pipefail\nsource ${JSON.stringify(join(ROOT, "bin", "lib", "nodedeps.sh"))}\nnd_require_host_platform node_modules ${plat} fixture\nprintf '%s\\n' "\${ESBUILD_BINARY_PATH-}"`],
      { cwd: work, encoding: "utf8", env: { PATH: `${pathDir}:${process.env.PATH}`, HOME: work, TMPDIR: tmpdir() } },
    );
    assert.equal(r.status, 0, `the stubbed package must satisfy the platform gate:\n${r.stderr.slice(-1500)}`);
    assert.ok(!/npm neutralized/.test(r.stderr), `the repair must not reach for npm when the package is present:\n${r.stderr.slice(-1500)}`);
    assert.ok(existsSync(join(nm, "@esbuild", plat, "bin", "esbuild")), "the stub the fixture wrote is the package the gate accepted");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
