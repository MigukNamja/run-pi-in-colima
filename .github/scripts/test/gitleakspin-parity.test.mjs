/**
 * Seam: the gitleaks pin. bin/lib/gitleakspin.sh is the canonical source; the
 * commit hook, both container templates and the image build must carry the
 * same version and both checksums, and a bump that misses one site fails here
 * naming that site. Split out of citestjob.test.mjs, which pins the CI job's
 * suite-log verdict.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runCommitHook } from "./gatefixturecarry.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const HOOK = join(ROOT, ".githooks", "pre-commit");
const GITLEAKSPIN = join(ROOT, "bin", "lib", "gitleakspin.sh");

function readPin() {
  const src = readFileSync(GITLEAKSPIN, "utf8");
  const version = src.match(/^GITLEAKS_VERSION=(\S+)$/m)?.[1];
  const x64 = src.match(/^GITLEAKS_SHA256_X64=([0-9a-f]{64})$/m)?.[1];
  const arm64 = src.match(/^GITLEAKS_SHA256_ARM64=([0-9a-f]{64})$/m)?.[1];
  assert.ok(version && x64 && arm64, `bin/lib/gitleakspin.sh must carry the canonical pin (version + both checksums): got version=${version} x64=${x64} arm64=${arm64}`);
  return { version, x64, arm64, asset: (arch) => `gitleaks_${version}_linux_${arch}.tar.gz` };
}

function pinText(rel) {
  const text = readFileSync(join(ROOT, rel), "utf8");
  assert.ok(text.length > 0, `${rel} is empty, so a pin comparison against it passes on a file the image never reads`);
  return text;
}

test("the pin agrees with the install hint the local gate prints, from the canonical pin (#498)", () => {
  const pin = readPin();
  const hook = pinText(".githooks/pre-commit");
  assert.match(hook, new RegExp(`v${pin.version.replace(/\./g, "\\.")}`), `.githooks/pre-commit must name v${pin.version}`);
  assert.match(hook, new RegExp(`gitleaks_${pin.version.replace(/\./g, "\\.")}_linux_x64`), ".githooks/pre-commit must name the same asset");
  assert.ok(hook.includes(pin.x64), ".githooks/pre-commit must carry the same sha256 as CI");
});

test("both Dockerfiles bake the same gitleaks pin the canonical module pins (#497 cross-pin, #498 canonical source)", () => {
  const pin = readPin();
  const imagebuild = pinText("bin/lib/image/imagebuild.sh");
  assert.match(imagebuild, new RegExp(`GITLEAKS_VERSION=${pin.version.replace(/\./g, "\\.")}`), "the smoke's expected version must track the canonical pin");
  const gitleaksTpl = pinText("bin/lib/slice/tpl/gitleaks.tpl");
  const dockerfileAfkTpl = pinText("bin/lib/slice/tpl/Dockerfile.afk.tpl");
  for (const [tpl, text] of [["gitleaks.tpl", gitleaksTpl], ["Dockerfile.afk.tpl", dockerfileAfkTpl]]) {
    assert.match(text, new RegExp(`GL_VERSION=${pin.version.replace(/\./g, "\\.")};`), `${tpl} must bake gitleaks ${pin.version} — the container's first commit must not need a download`);
    assert.match(text, /x86_64\) GL_ARCH=x64; GL_SHA256=[0-9a-f]{64}/, `${tpl} must carry the x64 digest`);
    assert.match(text, /aarch64\|arm64\) GL_ARCH=arm64; GL_SHA256=[0-9a-f]{64}/, `${tpl} must carry the arm64 digest (the sandbox host is arm64)`);
    assert.ok(text.includes(pin.x64), `${tpl} x64 digest must equal the canonical pin's — one pin, not two`);
    assert.ok(text.includes(pin.arm64), `${tpl} arm64 digest must equal the canonical pin's`);
    assert.match(text, /gitleaks version/, `${tpl} must assert the installed binary runs at the pinned version`);
    assert.match(text, /\*\) echo "unsupported architecture for the gitleaks install: \$\(uname -m\)" >&2; exit 1/, `${tpl} must refuse an unknown arch loudly, never install an unpinned binary`);
  }
});

test("every literal site equals the canonical pin — a bump that misses one fails naming that site (#498)", () => {
  const pin = readPin();
  const sites = [
    [".githooks/pre-commit", pinText(".githooks/pre-commit"), ["version", "x64", "arm64"]],
    ["gitleaks.tpl", pinText("bin/lib/slice/tpl/gitleaks.tpl"), ["version", "x64", "arm64"]],
    ["Dockerfile.afk.tpl", pinText("bin/lib/slice/tpl/Dockerfile.afk.tpl"), ["version", "x64", "arm64"]],
    ["bin/lib/image/imagebuild.sh", pinText("bin/lib/image/imagebuild.sh"), ["version"]],
  ];
  const values = { version: pin.version, x64: pin.x64, arm64: pin.arm64 };
  for (const [name, text, fields] of sites) {
    for (const f of fields) {
      assert.ok(text.includes(values[f]), `${name}: ${f} drifted from the canonical pin in bin/lib/gitleakspin.sh (${f}=${values[f]})`);
    }
  }
});

test("the hook carries a pinned arm64 pair next to the x64 one (#235, canonical source #498)", () => {
  const pin = readPin();
  const hook = pinText(".githooks/pre-commit");
  assert.match(hook, new RegExp(pin.asset("arm64").replace(/\./g, "\\.")), ".githooks/pre-commit must name the arm64 asset");
  assert.ok(hook.includes(pin.arm64), ".githooks/pre-commit must carry the arm64 sha256");
});

test("the printed install hint is arch-aware: the pinned pair follows uname -m (#235)", () => {
  const runHook = (arch) => {
    const dir = mkdtempSync(join(tmpdir(), "archhint-"));
    try {
      const stubBin = join(dir, "bin");
      mkdirSync(stubBin);
      writeFileSync(join(stubBin, "uname"), `#!/bin/sh\necho ${arch}\n`, { mode: 0o755 });
      const home = join(dir, "home");
      mkdirSync(home);
      const path = `${stubBin}:/usr/bin:/bin`;
      const probe = spawnSync("sh", ["-c", "command -v gitleaks"], { env: { PATH: path, HOME: home } });
      assert.notEqual(probe.status, 0, `test env broken: gitleaks resolves under the stub PATH (${path})`);
      const r = runCommitHook(HOOK, dir, stubBin, { PATH: path, HOME: home, PI_CODING_AGENT: "1" });
      return { status: r.status, stderr: r.stderr };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  const expectArchBlock = (arch, asset, sha) => {
    const r = runHook(arch);
    assert.equal(r.status, 1, `${arch}: a missing gitleaks must still block (fail-closed)`);
    assert.match(r.stderr, /gitleaks is not installed/, `${arch}: the block reason must survive`);
    assert.match(r.stderr, new RegExp(asset.replace(/\./g, "\\.")), `${arch}: must print the matching pinned asset`);
    assert.ok(r.stderr.includes(sha), `${arch}: must print the matching pinned sha256`);
  };
  const pin = readPin();
  expectArchBlock("x86_64", pin.asset("x64"), pin.x64);
  expectArchBlock("aarch64", pin.asset("arm64"), pin.arm64);
  expectArchBlock("arm64", pin.asset("arm64"), pin.arm64);

  const unknown = runHook("riscv64");
  assert.equal(unknown.status, 1, "an unpinned arch must still block (fail-closed)");
  assert.match(unknown.stderr, /riscv64/, "the message must name the unpinned arch");
  assert.match(unknown.stderr, /Do not bypass this gate/, "the bypass warning must survive");
  assert.ok(!unknown.stderr.includes("linux_x64") && !unknown.stderr.includes("linux_arm64"),
    "an unpinned arch must not be handed a pinned asset it cannot run");
});

test("a present-but-unusable gitleaks binary gets the same checksum-verified install instruction (#299)", () => {
  const dir = mkdtempSync(join(tmpdir(), "brokenhleb-"));
  try {
    const stubBin = join(dir, "bin");
    mkdirSync(stubBin);
    writeFileSync(join(stubBin, "uname"), "#!/bin/sh\necho x86_64\n", { mode: 0o755 });
    writeFileSync(join(stubBin, "gitleaks"), "this is not a binary\n", { mode: 0o755 });
    const home = join(dir, "home");
    mkdirSync(home);
    const r = runCommitHook(HOOK, dir, stubBin, { PATH: `${stubBin}:/usr/bin:/bin`, HOME: home, PI_CODING_AGENT: "1" });
    assert.equal(r.status, 1, "a broken gitleaks must still block (fail-closed)");
    assert.match(r.stderr, /gitleaks is not installed or not usable/, "the broken binary must surface as unusable");
    assert.match(r.stderr, /checksum-verified/, "the install instruction must print, as for a missing binary");
    const pin = readPin();
    assert.match(r.stderr, new RegExp(pin.asset("x64").replace(/\./g, "\\.")));
    assert.ok(r.stderr.includes(pin.x64),
      "the matching pinned sha256 must print");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
