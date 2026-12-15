/**
 * Dockerfetch family kit — the per-test stage.
 *
 * `makeDockerfetchFixture` assembles one disposable run: a stage with the ghfetch helper
 * planted in its bin, the stubbed PATH, the served payloads and the release
 * registry, plus the two runners (`run` executes a specialized Dockerfile
 * fragment under the stubs, `runHelper` invokes the helper directly) and the
 * curl log they share.
 */

import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractHelper } from "./dockerfetch-render.mjs";
import { writeStubs } from "./dockerfetch-stubs.mjs";
import { buildGitleaksTarball, buildTarball, hostArch, registerAssets, sha256, writeShaFiles } from "./dockerfetch-tarballs.mjs";
import { spawnBackstopMs } from "../../../../../harness/lib/spawnbackstop.mjs";

function writeStageHelper(stage) {
  mkdirSync(join(stage, "bin"), { recursive: true });
  writeFileSync(join(stage, "bin", "ghfetch"), extractHelper());
  chmodSync(join(stage, "bin", "ghfetch"), 0o755);
}

function fixtureRunner(dir, stubBin, payloads, log) {
  const run = (frag, env = {}) => {
    writeFileSync(log, "");
    const fragPath = join(dir, "step.sh");
    writeFileSync(fragPath, frag);
    const r = spawnSync("sh", [fragPath], {
      cwd: dir,
      encoding: "utf8",
      timeout: spawnBackstopMs(),
      env: {
        PATH: `${stubBin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
        GHFETCH_CURL_LOG: log,
        GHFETCH_STUB_STATE: dir,
        GHFETCH_STUB_PAYLOADS: payloads,
        ...env,
      },
    });
    return { r, lines: () => readFileSync(log, "utf8").split("\n").filter(Boolean) };
  };
  const runHelper = (args, env = {}) => {
    const helperPath = join(dir, "ghfetch.sh");
    writeFileSync(helperPath, extractHelper());
    chmodSync(helperPath, 0o755);
    return spawnSync("sh", [helperPath, ...args], {
      cwd: dir,
      encoding: "utf8",
      timeout: spawnBackstopMs(),
      env: {
        PATH: `${stubBin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
        GHFETCH_CURL_LOG: log,
        GHFETCH_STUB_STATE: dir,
        GHFETCH_STUB_PAYLOADS: payloads,
        ...env,
      },
    });
  };
  return { run, runHelper };
}

export function makeDockerfetchFixture(t, { rgSha = "honest", uvSha = "honest", gitleaksVersion = "v8.30.1" } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "dockerfetch-"));
  const stage = join(dir, "stage");
  const payloads = join(dir, "payloads");
  const stubBin = join(dir, "stub");
  mkdirSync(stage, { recursive: true });
  mkdirSync(payloads, { recursive: true });
  mkdirSync(stubBin, { recursive: true });
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  writeStubs(stubBin);
  writeStageHelper(stage);

  const arch = hostArch();
  const fdTar = buildTarball(dir, { payloads, inner: `fd-v10.5.0-${arch}-unknown-linux-musl`, file: "fd", content: "#!/bin/sh\necho fd-test-binary\n" });
  const rgTar = buildTarball(dir, { payloads, inner: `ripgrep-15.2.0-${arch}-unknown-linux-musl`, file: "rg", content: "#!/bin/sh\necho rg-test-binary\n" });
  const uvTar = buildTarball(dir, { payloads, inner: `uv-${arch}-unknown-linux-musl`, file: "uv", content: "#!/bin/sh\necho uv-test-binary\n" });
  const { glAsset, glTar } = buildGitleaksTarball(dir, payloads, arch, gitleaksVersion);
  const { rgShaFile, uvShaFile } = writeShaFiles(payloads, arch, { rgSha, uvSha, rgTar, uvTar });

  const assets = registerAssets(payloads, [
    [`fd-v10.5.0-${arch}-unknown-linux-musl.tar.gz`, fdTar],
    [`ripgrep-15.2.0-${arch}-unknown-linux-musl.tar.gz`, rgTar],
    [`ripgrep-15.2.0-${arch}-unknown-linux-musl.tar.gz.sha256`, rgShaFile],
    [`uv-${arch}-unknown-linux-musl.tar.gz`, uvTar],
    [`uv-${arch}-unknown-linux-musl.tar.gz.sha256`, uvShaFile],
    [glAsset, glTar],
  ]);
  writeFileSync(join(dir, "release.json"), JSON.stringify({ assets }));

  const log = join(dir, "curl.log");
  const { run, runHelper } = fixtureRunner(dir, stubBin, payloads, log);
  return { dir, stage, payloads, stubBin, bin: join(stage, "bin"), log, arch, tarballs: { fd: fdTar, rg: rgTar, uv: uvTar, gitleaks: glTar }, run, runHelper };
}
