/**
 * Dockerfetch family kit — the payload builders.
 *
 * The stubbed network serves real tarballs: fd/ripgrep/uv stand-ins built
 * on the spot, a gitleaks stand-in that reports a chosen version, the
 * upstream `.sha256` sidecars (honest or sabotaged), and the release.json
 * asset registry the API fallback reads. `hostArch` and `sha256` are the
 * raw facts the builders and the suites share.
 */

import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import assert from "node:assert/strict";
import { GITLEAKS_VERSION } from "./dockerfetch-render.mjs";
import { cpTree } from "../../../../../harness/lib/cptree.mjs";

export function hostArch() {
  const m = spawnSync("uname", ["-m"], { encoding: "utf8" }).stdout.trim();
  assert.ok(m === "x86_64" || m === "aarch64" || m === "arm64", `unsupported host arch for the ghfetch suite: ${m}`);
  return m === "x86_64" ? "x86_64" : "aarch64";
}

export const sha256 = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");

export function buildTarball(dir, { payloads, inner, file, content }) {
  const b = join(dir, "tarbuild", inner);
  mkdirSync(b, { recursive: true });
  writeFileSync(join(b, file), content);
  const out = join(payloads, `${inner}.tar.gz`);
  const r = spawnSync("tar", ["czf", out, "-C", join(dir, "tarbuild"), inner]);
  assert.equal(r.status, 0, `tar czf ${inner} failed: ${r.stderr}`);
  return out;
}

export function buildGitleaksTarball(dir, payloads, arch, gitleaksVersion) {
  const glDir = join(dir, "tarbuild", "gitleaks-flat");
  mkdirSync(glDir, { recursive: true });
  writeFileSync(join(glDir, "gitleaks"), `#!/bin/sh\nprintf '%s\\n' '${gitleaksVersion}'\n`);
  const glAsset = `gitleaks_${GITLEAKS_VERSION}_linux_${arch === "x86_64" ? "x64" : "arm64"}.tar.gz`;
  const glTar = join(payloads, glAsset);
  const glTarR = spawnSync("tar", ["czf", glTar, "-C", glDir, "gitleaks"]);
  assert.equal(glTarR.status, 0, `tar czf ${glAsset} failed: ${glTarR.stderr}`);
  return { glAsset, glTar };
}

export function writeShaFiles(payloads, arch, { rgSha, uvSha, rgTar, uvTar }) {
  const rgShaName = `ripgrep-15.2.0-${arch}-unknown-linux-musl.tar.gz.sha256`;
  const uvShaName = `uv-${arch}-unknown-linux-musl.tar.gz.sha256`;
  const zero = "0".repeat(64);
  writeFileSync(join(payloads, rgShaName), `${rgSha === "honest" ? sha256(rgTar) : zero}  ripgrep-15.2.0-${arch}-unknown-linux-musl.tar.gz\n`);
  writeFileSync(join(payloads, uvShaName), `${uvSha === "honest" ? sha256(uvTar) : zero}  uv-${arch}-unknown-linux-musl.tar.gz\n`);
  return { rgShaFile: join(payloads, rgShaName), uvShaFile: join(payloads, uvShaName) };
}

export function registerAssets(payloads, specs) {
  const assets = [];
  specs.forEach(([name, file]) => {
    const id = 101 + assets.length;
    assets.push({ name, id });
    cpTree(file, join(payloads, `asset-${id}`));
  });
  return assets;
}
