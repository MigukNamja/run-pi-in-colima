import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseTools, readTools, requireTools, TOOL_KINDS } from "../../src/cezarimage/cezarimage-pins.mjs";

const CezarImageErrorShape = { name: "CezarImageError" };
const ROOT = resolve(import.meta.dirname, "../../../../");
const tools = readTools({ repoRoot: ROOT });
const toolsSh = readFileSync(new URL("../../../cezar/lib/tools.sh", import.meta.url), "utf8");
const installSh = readFileSync(new URL("../../../cezar/image-install.sh", import.meta.url), "utf8");
const releaseSh = readFileSync(new URL("../../../cezar/lib/release.sh", import.meta.url), "utf8");
const dockerfile = readFileSync(new URL("../../Dockerfile", import.meta.url), "utf8");

const byKind = (k) => tools.filter((r) => r.kind === k);

test("the manifest is the full tool inventory of the image", () => {
  assert.ok(tools.length >= 16, `want at least 16 rows, got ${tools.length}`);
  const names = tools.map((r) => r.name);
  assert.equal(new Set(names).size, names.length, "row names are unique");
  for (const r of tools) assert.ok(TOOL_KINDS.includes(r.kind), `${r.name}: kind ${r.kind}`);
  for (const name of ["rg", "fd", "zanity", "gitleaks", "repowise", "pi"]) assert.ok(names.includes(name), name);
});

test("every apt row is installed by the Dockerfile's apt layer and is unpinned", () => {
  assert.ok(byKind("apt").length >= 12, "the apt layer is fully inventoried");
  for (const r of byKind("apt")) {
    assert.match(dockerfile, new RegExp(`\\b${r.asset}\\b`), r.asset);
    assert.equal(r.version, "-", `${r.name}: apt rows are Debian-trust`);
  }
});

test("every release row pins an exact version with both arch digests and templates", () => {
  for (const r of byKind("release")) {
    assert.match(r.version, /^\d+\.\d+\.\d+$/, `${r.name} version`);
    for (const k of ["sha_x64", "sha_arm64"]) assert.match(r[k], /^[0-9a-f]{64}$/, `${r.name} ${k}`);
    for (const k of ["asset", "binpath"]) {
      assert.match(r[k], /\{v\}/, `${r.name} ${k}`);
      assert.match(r[k], /\{arch\}/, `${r.name} ${k}`);
    }
  }
});

test("the release rows pin the versions the cockpit trusts", () => {
  const by = Object.fromEntries(tools.map((r) => [r.name, r]));
  assert.equal(by.rg.version, "15.2.0");
  assert.equal(by.rg.tag, "15.2.0");
  assert.equal(by.fd.version, "10.5.0");
  assert.equal(by.fd.tag, "v10.5.0");
});

test("the single-file rows pin the release digests GitHub publishes for the asset", () => {
  const [zanity] = byKind("binary");
  assert.equal(zanity.repo, "benomahony/zanity");
  assert.equal(zanity.version, "0.7.19");
  assert.equal(zanity.tag, "v0.7.19");
  assert.equal(zanity.asset, "zanity-linux-{arch}");
  assert.equal(zanity.binpath, "-", "a single-file asset carries nothing to extract");
  assert.equal(zanity.sha_x64, "30f1eff4b3ee0fba1d41b16441f619c7d1a44dcfc6c73adb22f3aa07d4b3ef68");
  assert.equal(zanity.sha_arm64, "3b2c0cc55710546d3fcc943f0e21334cfab7c64d46903d01c8cd6b04d42e5e0e");
});

test("a binary row is installed by install_binary and judged by the same census", () => {
  assert.match(toolsSh, /\bbinary\)/);
  assert.match(releaseSh, /^install_binary\(\) \{/m);
});

test("every custom row's install function exists and the image runs install plus census", () => {
  for (const r of byKind("custom")) {
    assert.match(toolsSh, new RegExp(`^install_${r.name}\\(\\) \\{`, "m"), r.name);
    assert.match(r.version, /^[A-Z][A-Z0-9_]*$/, `${r.name} version var`);
  }
  assert.match(installSh, /tools_install_all/);
  assert.match(installSh, /tools_census/);
  assert.match(toolsSh, /^tools_census\(\) \{/m);
  assert.match(toolsSh, /^tools_install_all\(\) \{/m);
  assert.match(toolsSh, /tools_rows/);
});

test("the external row resolves pi's version from PI_CLI_PKG", () => {
  const [pi] = byKind("external");
  assert.equal(pi.name, "pi");
  assert.equal(pi.version, "PI_CLI_PKG");
});

test("the validator refuses broken manifests", () => {
  const shas = `${"a".repeat(64)}|${"b".repeat(64)}`;
  const good = `rg|release|15.2.0|15.2.0|BurntSushi/ripgrep|ripgrep-{v}-{arch}.tar.gz|ripgrep-{v}-{arch}/rg|${shas}|-`;
  const single = `zanity|binary|0.7.1|v0.7.1|benomahony/zanity|zanity-linux-{arch}|-|${shas}|-`;
  const bads = {
    "missing digest": good.replace("a".repeat(64), ""),
    "floating version": good.replace("15.2.0|15.2.0", "15.x|15.x"),
    "unknown kind": good.replace("|release|", "|snap|"),
    "short row": "rg|release|15.2.0",
    "empty name": good.replace(/^rg\|/, "|"),
    "apt without package": "jq|apt|-|-|-|-|-|-|-|-",
    "custom without env var": "gitleaks|custom|8.30.1|-|-|-|-|-|-|version",
    "binary without a digest": single.replace("a".repeat(64), ""),
    "binary with a floating version": single.replace("|0.7.1|", "|latest|"),
    "binary asset without an arch": single.replace("{arch}", "x86_64"),
    "binary row with a binpath": single.replace("|-|a", "|zanity|a"),
    "binary asset that is an archive": single.replace("zanity-linux-{arch}", "zanity-{arch}.tar.gz"),
  };
  for (const [why, text] of Object.entries(bads)) {
    assert.throws(() => requireTools(parseTools(text)), CezarImageErrorShape, why);
  }
  assert.deepEqual(requireTools(parseTools(good)).map((r) => r.name), ["rg"]);
  assert.doesNotThrow(() => requireTools(parseTools(single)));
});
