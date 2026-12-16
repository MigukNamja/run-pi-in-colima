import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readAllFiles } from "../harness/lib/readall.mjs";
import { materialize, runInstaller } from "../harness/lib/compatmaterialize.mjs";
import { renderDockerfile } from "../harness/lib/compatrender.mjs";
import { CANARY, ERA_MODEL_REF, LAUNCHERS, PROVIDERKEYS, ROOT, SHIPMANIFEST, eraScaffoldFile, fixtureEnvBytes, sh } from "../harness/lib/compatenv.mjs";
import { existAll } from "../harness/lib/existprobe.mjs";

/**
 * Seam: ticket #316 — offline backward-compatibility contract. The checked-in
 * fixture (harness/fixtures/compatroundtrip, see its PROVENANCE.md) is the
 * rendered-artifact set this repo's installer wrote at pinned commit
 * 066e1e5c61a79365496a62b7a9b812f4c43aba6d (the version axis — the repo has
 * no tags). The current installer re-provisions a materialized copy fully
 * offline (--skip-build, docker/npm neutralized on PATH) and the suite
 * asserts the result is consumable: the launcher preflight matrix passes as
 * bin/tui.sh runs it, the host-owned .env is byte-preserved, the models
 * baseline is read not clobbered, shipped libraries are current, and the old
 * Dockerfile/launcher shapes upgrade in place. A second run mutates the
 * fixture the way an old version would have written it and must fail with
 * the reason named.
 *
 * The fixture borrows the checkout's node_modules (the offline harness
 * neutralizes npm, so it cannot install its own). That directory is shared
 * with the sandbox through the bind mount, so it routinely holds the HOST's
 * esbuild platform while the test runs under the sandbox's node: a plain
 * symlink then trips the installer's wrong-platform repair, which needs npm
 * and dies. The borrow is therefore a per-package link farm whose @esbuild
 * family always carries a directory for the running platform (the real one
 * when the host installed a matching toolchain, a stub otherwise) — the
 * platform gate is not this seam's subject, the offline upgrade is.
 */

function assertInstallRan(run) {
  assert.equal(
    run.status,
    0,
    `the installer must upgrade the pinned scaffold offline\n--- stderr tail ---\n${run.stderr.slice(-2000)}`,
  );
  assert.ok(!/^ERROR:/m.test(run.stderr), `an offline upgrade must not die: ${run.stderr.slice(-2000)}`);
  assert.match(
    run.stdout,
    /Sandbox ready — ONE provisioning, TWO launchers \(the mode choice is run-time only\)\./,
    "the run must end in the done banner (bin/lib/initrepolib/donesummary.sh) — a silent tail would hide every later phase's outcome",
  );
}

function assertBakedConfigsKept(m) {
  const ref = sh(`source ${JSON.stringify(PROVIDERKEYS)} && pk_prev_model_ref .sandcastle/tui.mts`, { cwd: m.repo });
  assert.equal(ref.status, 0, `pk_prev_model_ref failed: ${ref.stderr}`);
  assert.equal(ref.stdout.trim(), ERA_MODEL_REF, "the regenerated tui.mts must keep the old baked model reference binding");
  const modelsAfter = readFileSync(join(m.repo, ".sandcastle", "models.json"));
  assert.ok(
    modelsAfter.equals(eraScaffoldFile(".sandcastle/models.json")),
    "the models baseline must be read, not clobbered: bytes survive the round trip unchanged",
  );
  const tracked = sh("git ls-files .sandcastle/models.json", { cwd: m.repo });
  assert.equal(
    tracked.stdout.trim(),
    "",
    "the untrack migration must have run: the regenerated-every-provision baseline is no longer tracked",
  );
  const envAfter = readFileSync(join(m.repo, ".sandcastle", ".env"));
  assert.ok(
    envAfter.equals(Buffer.concat([fixtureEnvBytes(), Buffer.from(`${CANARY}\n`)])),
    "the host-owned .env is write-once: the installer must leave its bytes (canary included) untouched",
  );
}

function assertShippedCurrent(m) {
  const entries = sh(`source ${JSON.stringify(SHIPMANIFEST)} && printf '%s\\n' "\${SHIPMANIFEST_ENTRIES[@]}"`);
  assert.equal(entries.status, 0, `reading SHIPMANIFEST_ENTRIES failed: ${entries.stderr}`);
  const entryList = entries.stdout.split("\n").filter(Boolean);
  const existSet = existAll(m.repo, entryList);
  const shippedBytes = readAllFiles(m.repo, entryList);
  const currentBytes = readAllFiles(ROOT, entryList);
  for (const entry of entryList) {
    assert.ok(existSet.has(entry), `shipped manifest entry ${entry} must exist in the upgraded fixture`);
    if (!LAUNCHERS.includes(entry)) {
      assert.ok(
        shippedBytes.get(entry).equals(currentBytes.get(entry)),
        `shipped ${entry} must be the current version, byte for byte`,
      );
    }
  }
}

function assertLaunchersUpgraded(m, run) {
  const tuiSh = readFileSync(join(m.repo, "bin", "tui.sh"), "utf8");
  assert.ok(tuiSh.includes("launcher_preflight"), "the upgraded interactive launcher must carry the launcherlib preflight");
  const afkSh = readFileSync(join(m.repo, "bin", "afk.sh"), "utf8");
  assert.ok(afkSh.includes("launcher_preflight"), "the upgraded AFK launcher must carry the launcherlib preflight");
  assert.ok(!readFileSync(join(m.repo, "bin", "afk.sh")).equals(eraScaffoldFile("bin/afk.sh")),
    "the era AFK launcher must have been upgraded in place");
  assert.ok(!readFileSync(join(m.repo, "bin", "tui.sh")).equals(eraScaffoldFile("bin/tui.sh")),
    "the era interactive launcher must have been upgraded in place");
  const parse = sh("bash -n bin/afk.sh && bash -n bin/tui.sh && bash -n .sandcastle/entrypoint.sh", { cwd: m.repo });
  assert.equal(parse.status, 0, `the upgraded launchers and entrypoint must parse clean: ${parse.stderr}`);
  assert.ok(existsSync(join(m.repo, ".sandcastle", "entrypoint.sh")), "the entrypoint wrapper must have been created");
  assert.match(
    run.stderr,
    /does not exist yet/,
    "with --skip-build offline the expected outcome is the image-does-not-exist warning, not a build",
  );
}

function assertDockerfilesRendered(work, m) {
  const dfaAfter = readFileSync(join(m.repo, ".sandcastle", "Dockerfile.afk"));
  assert.ok(dfaAfter.equals(renderDockerfile(work, "Dockerfile.afk.tpl", m)),
    "the upgraded Dockerfile.afk must equal a fresh render of the current template (same pins)");
  const dfAfter = readFileSync(join(m.repo, ".sandcastle", "Dockerfile"));
  assert.ok(dfAfter.equals(renderDockerfile(work, "Dockerfile.tpl", m)),
    "the upgraded interactive Dockerfile must equal a fresh render of the current template (same pins)");
}

test("the current installer re-provisions the pinned old scaffold offline and the result is consumable", () => {
  const work = mkdtempSync(join(tmpdir(), "compatrt-"));
  try {
    const m = materialize(work);
    const run = runInstaller(m);
    assertInstallRan(run);
    assertBakedConfigsKept(m);
    assertShippedCurrent(m);
    assertLaunchersUpgraded(m, run);
    assertDockerfilesRendered(work, m);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("an old-version mutation the copied set cannot serve fails the re-provision with the reason named", () => {
  const work = mkdtempSync(join(tmpdir(), "compatrt-mutation-"));
  try {
    const m = materialize(work, { modelRefMutation: "gone/old-model" });
    const run = runInstaller(m);
    assert.notEqual(run.status, 0, "a MODEL_REF the copied provider set cannot resolve must fail the upgrade");
    assert.match(
      run.stderr,
      /provider 'gone', which the copied set no longer has/,
      "the failure must name the reason: the provider is gone from the copied set",
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
