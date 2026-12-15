import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEPCRUISER_PIN, INSTALL, PINS, ROOT, isolatedPath, makeCezarinstallFixture, runInstallScript, stub } from "./cezarinstall-fixture.mjs";

function installed() {
  const fx = makeCezarinstallFixture();
  const r = runInstallScript(fx, []);
  assert.equal(r.status, 0, r.out + r.err);
  return fx;
}

test("--check passes on a complete fixture and prints each tool with its pin", () => {
  const fx = installed();
  const r = runInstallScript(fx, ["--check"]);
  assert.equal(r.status, 0, r.out + r.err);
  assert.match(r.out, new RegExp(`ok\\s+gitleaks\\s.*pin ${PINS.gitleaks.replaceAll(".", "\\.")}`));
  assert.match(r.out, new RegExp(`ok\\s+repowise\\s.*pin ${PINS.repowise.replaceAll(".", "\\.")}`));
  for (const name of ["gh", "jq", "git", "node", "bash", "libs", "esbuild", "memory", "script"]) assert.match(r.out, new RegExp(`ok\\s+${name}\\b`));
});

test("--check names every piece removed from the fixture and exits non-zero", () => {
  const cases = [
    ["vito/cezar/cezar-gate.sh", /missing\s+script\s+vito\/cezar\/cezar-gate\.sh/],
    ["afk-run/src/freeidsscope.mjs", /missing\s+script\s+afk-run\/src\/freeidsscope\.mjs/],
    ["harness/lib/v8tolcov.mjs", /missing\s+script\s+harness\/lib\/v8tolcov\.mjs/],
    ["harness/lib/capturedefect.mjs", /missing\s+script\s+harness\/lib\/capturedefect\.mjs/],
    [".github/scripts", /missing\s+script\s+\.github\/scripts\//],
    ["node_modules/.bin/esbuild", /missing\s+esbuild/],
    [".ai/cezar/workflows/afk-ticket.yaml", /missing\s+workflow/],
  ];
  for (const [path, expected] of cases) {
    const fx = installed();
    rmSync(join(fx.target, path), { recursive: true, force: true });
    const r = runInstallScript(fx, ["--check"]);
    assert.equal(r.status, 1, path);
    assert.match(r.out, expected, path);
  }
  for (const name of ["gitleaks", "repowise", "gh", "jq"]) {
    const fx = installed();
    rmSync(join(fx.bin, name));
    const r = runInstallScript(fx, ["--check"], { PATH: isolatedPath(fx) });
    assert.equal(r.status, 1, name);
    assert.match(r.out, new RegExp(`missing\\s+${name}\\b`), name);
  }
});

test("a node_modules without depcruise is reported missing by name", () => {
  const bare = installed();
  rmSync(join(bare.target, "node_modules/.bin/depcruise"));
  const absent = runInstallScript(bare, ["--check"]);
  assert.equal(absent.status, 1);
  assert.match(absent.out, /missing\s+libs.*node_modules\/\.bin\/depcruise/);
  assert.doesNotMatch(absent.out, /^ok\s+libs\b/m);
});

test("a lockfile that names no dependency-cruiser version is a gap, not an ok", () => {
  const fx = installed();
  writeFileSync(join(fx.target, "package-lock.json"), '{"changed":true}\n');
  const r = runInstallScript(fx, ["--check"]);
  assert.equal(r.status, 1);
  assert.match(r.out, /missing\s+libs.*names no dependency-cruiser version/);
  assert.doesNotMatch(r.out, /^ok\s+libs\b/m);
});

test("a node_modules whose dependency-cruiser differs from the lockfile pin is a gap", () => {
  const fx = installed();
  stub(join(fx.target, "node_modules/.bin"), "depcruise", "echo 0.0.1");
  const r = runInstallScript(fx, ["--check"]);
  assert.equal(r.status, 1);
  assert.match(r.out, new RegExp(`missing\\s+libs.*'0\\.0\\.1'.*pins ${DEPCRUISER_PIN.replaceAll(".", "\\.")}`));
});

test("a pinned tool reporting a version that merely extends the pin is a gap", () => {
  const fx = installed();
  stub(fx.bin, "gitleaks", `echo ${PINS.gitleaks}9`);
  const r = runInstallScript(fx, ["--check"]);
  assert.equal(r.status, 1);
  assert.match(r.out, new RegExp(`missing\\s+gitleaks.*pin ${PINS.gitleaks.replaceAll(".", "\\.")}`));
  assert.doesNotMatch(r.out, /^ok\s+gitleaks\b/m);
});

test("the host probe reads the pin from the whole version output, not its first line", () => {
  const fx = installed();
  stub(fx.bin, "repowise", `printf 'notice: repowise is unmaintained\\nrepowise, version ${PINS.repowise}\\n'`);
  const r = runInstallScript(fx, ["--check"]);
  assert.equal(r.status, 0, r.out + r.err);
  assert.match(r.out, new RegExp(`ok\\s+repowise\\s.*pin ${PINS.repowise.replaceAll(".", "\\.")}`));
});

test("a tool whose version differs from the pin read from Dockerfile.afk.tpl is a gap", () => {
  const fx = installed();
  stub(fx.bin, "gitleaks", "echo 0.0.1");
  stub(fx.bin, "repowise", 'echo "repowise, version 0.0.1"');
  const r = runInstallScript(fx, ["--check"]);
  assert.equal(r.status, 1);
  assert.match(r.out, new RegExp(`missing\\s+gitleaks.*pin ${PINS.gitleaks.replaceAll(".", "\\.")}`));
  assert.match(r.out, new RegExp(`missing\\s+repowise.*pin ${PINS.repowise.replaceAll(".", "\\.")}`));
});

test("the installer carries no pinned version or digest of its own", () => {
  const files = [INSTALL, ...readdirSync(join(ROOT, "vito/cezar/lib")).map((f) => join(ROOT, "vito/cezar/lib", f))];
  const gl = readFileSync(join(ROOT, "bin/lib/gitleakspin.sh"), "utf8");
  const digests = [...gl.matchAll(/^GITLEAKS_SHA256_\w+=(\S+)$/gm)].map((m) => m[1]);
  for (const f of files) {
    const text = readFileSync(f, "utf8");
    for (const lit of [PINS.gitleaks, PINS.repowise, ...digests]) assert.ok(!text.includes(lit), `${f} copies ${lit}`);
    assert.doesNotMatch(text, /\b(?:2\.38|4\.2)\b/, `${f} copies a minimum version`);
  }
});

test("memory, node major and the proxy warning are probed", () => {
  const fx = installed();
  writeFileSync(join(fx.base, "meminfo"), "MemAvailable:   4000000 kB\n");
  assert.match(runInstallScript(fx, ["--check"]).out, /missing\s+memory/);
  writeFileSync(join(fx.base, "meminfo"), "MemAvailable:   16000000 kB\n");
  stub(fx.bin, "node", `case "$1" in -p) echo ${Number(PINS.node) - 1}.0.0 ;; -e) echo "(node) [UNDICI-EHPA] Warning" >&2 ;; esac`);
  const r = runInstallScript(fx, ["--check"]);
  assert.match(r.out, /missing\s+node\s/);
  assert.match(r.out, /missing\s+node-proxy/);
  stub(fx.bin, "node", `case "$1" in -p) echo ${PINS.node}.0.0 ;; -e) echo "(node) [UNDICI-EHPA] Warning" >&2 ;; esac`);
  assert.match(runInstallScript(fx, ["--check"]).out, /missing\s+node-proxy/);
});

test("an unknown flag is a usage error", () => {
  const fx = makeCezarinstallFixture();
  assert.equal(runInstallScript(fx, ["--bogus"]).status, 2);
});
