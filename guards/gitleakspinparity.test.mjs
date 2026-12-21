import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const DEPS = "deps.list";
const SEMVER = String.raw`\d+\.\d+\.\d+`;
const SHA = String.raw`[0-9a-f]{64}`;
const GL_VERSION_LINE = (semver) => new RegExp(`^GITLEAKS_VERSION=(${semver})$`, "gm");
const GL_SHA_LINES = new RegExp(`^GITLEAKS_SHA256_(?:X64|ARM64)=(${SHA})$`, "gm");
const GL_VERSION_INLINED = new RegExp(`GL_VERSION=(${SEMVER})`, "g");
const GL_SHA_INLINED = new RegExp(`GL_SHA256=(${SHA})`, "g");
const GL_ANY_VERSION = new RegExp(`(${SEMVER})`, "g");
const GL_QUOTED_SHA = new RegExp(`GL_SHA256="(${SHA})"`, "g");
const SITES = [
  { file: "bin/lib/gitleakspin.sh", version: GL_VERSION_LINE(SEMVER), digests: GL_SHA_LINES, versions: 1, digestCount: 2 },
  { file: "bin/lib/image/imagebuild.sh", version: GL_VERSION_LINE(SEMVER), digests: null, versions: 1, digestCount: 0 },
  { file: "bin/lib/slice/tpl/Dockerfile.afk.tpl", version: GL_VERSION_INLINED, digests: GL_SHA_INLINED, versions: 1, digestCount: 2 },
  { file: "bin/lib/slice/tpl/gitleaks.tpl", version: GL_VERSION_INLINED, digests: GL_SHA_INLINED, versions: 1, digestCount: 2 },
  { file: ".githooks/pre-commit", version: GL_ANY_VERSION, digests: GL_QUOTED_SHA, versions: 7, digestCount: 2 },
  { file: "harness/fixtures/templates/Dockerfile.afk.golden", version: GL_VERSION_INLINED, digests: GL_SHA_INLINED, versions: 1, digestCount: 2 },
  { file: "harness/fixtures/templates/Dockerfile.golden", version: GL_VERSION_INLINED, digests: GL_SHA_INLINED, versions: 1, digestCount: 2 },
];
const TOTAL_VERSIONS = SITES.reduce((n, s) => n + s.versions, 0);
const TOTAL_DIGESTS = SITES.reduce((n, s) => n + s.digestCount, 0);

function owner(root) {
  const rows = readFileSync(join(root, DEPS), "utf8").split("\n").filter((l) => l.startsWith("gitleaks "));
  assert.equal(rows.length, 1, `deps.list must declare exactly one gitleaks row, found ${rows.length}`);
  const fields = Object.fromEntries([...rows[0].matchAll(/([a-z]+)=("[^"]*"|\S+)/g)].map((m) => [m[1], m[2].replace(/^"(.*)"$/, "$1")]));
  const colon = fields.pin.indexOf(":");
  assert.ok(colon > 0, `the gitleaks row's pin is a locator, path:regex, got ${fields.pin}`);
  const rel = fields.pin.slice(0, colon);
  const version = new RegExp(fields.pin.slice(colon + 1) + `(${SEMVER})`, "m").exec(readFileSync(join(root, rel), "utf8"));
  assert.ok(version, `${rel} carries no version the locator ${fields.pin} resolves to`);
  const assets = Object.fromEntries(fields.assets.split(",").map((a) => a.split(":")));
  assert.match(assets.x86_64 ?? "", new RegExp(`^${SHA}$`), "the gitleaks row's x86_64 asset is not a sha256");
  assert.match(assets.aarch64 ?? "", new RegExp(`^${SHA}$`), "the gitleaks row's aarch64 asset is not a sha256");
  return { version: version[1], digests: [assets.x86_64, assets.aarch64] };
}

function siteFindings(root, site, own) {
  const text = readFileSync(join(root, site.file), "utf8");
  const vs = [...text.matchAll(site.version)].map((m) => m[1]);
  const ds = site.digests ? [...text.matchAll(site.digests)].map((m) => m[1]) : [];
  const findings = [];
  if (vs.length !== site.versions) findings.push(`${site.file}: ${vs.length} version pin(s) found, ${site.versions} expected — if the count is deliberate, update the SITES census in this suite`);
  if (ds.length !== site.digestCount) findings.push(`${site.file}: ${ds.length} digest pin(s) found, ${site.digestCount} expected — if the count is deliberate, update the SITES census in this suite`);
  for (const v of vs) if (v !== own.version) findings.push(`${site.file}: version ${v} drifts from the deps.list owner's ${own.version}`);
  if (site.digestCount > 0) {
    const want = [...own.digests].sort().join(" ");
    const got = [...ds].sort().join(" ");
    if (want !== got) findings.push(`${site.file}: digests [${got || "none"}] drift from the deps.list owner's [${want}]`);
  }
  return { findings, versions: vs.length, digests: ds.length };
}

function collectFindings(root) {
  const own = owner(root);
  const findings = [];
  let versions = 0;
  let digests = 0;
  for (const site of SITES) {
    const at = siteFindings(root, site, own);
    findings.push(...at.findings);
    versions += at.versions;
    digests += at.digests;
  }
  if (versions !== TOTAL_VERSIONS) findings.push(`tree-wide: ${versions} version pin sites found across all pin files, ${TOTAL_VERSIONS} expected`);
  if (digests !== TOTAL_DIGESTS) findings.push(`tree-wide: ${digests} digest pin sites found across all pin files, ${TOTAL_DIGESTS} expected`);
  return findings;
}

function pinFixture() {
  const dir = mkdtempSync(join(tmpdir(), "gitleaks-parity-"));
  for (const rel of [DEPS, ...SITES.map((s) => s.file)]) {
    const dst = join(dir, rel);
    mkdirSync(dirname(dst), { recursive: true });
    copyFileSync(join(ROOT, rel), dst);
  }
  return dir;
}

const edit = (dir, rel, fn) => {
  const p = join(dir, rel);
  writeFileSync(p, fn(readFileSync(p, "utf8")));
};

const mutated = (rel, fn) => {
  const dir = pinFixture();
  try {
    edit(dir, rel, fn);
    return collectFindings(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const lastDigestOf = (needle) => (t) => {
  const idx = t.lastIndexOf(needle);
  assert.ok(idx > 0, `the fixture lost its last ${needle} site — the mutation has nothing to hit`);
  return t.slice(0, idx) + `${needle}${"f".repeat(64)}` + t.slice(idx + needle.length + 64);
};

test("every production gitleaks pin site equals the deps.list owner's version and digests", () => {
  assert.deepEqual(collectFindings(ROOT), []);
});

test("the site census is exact — a missing or extra pin site cannot pass vacuously", () => {
  const dir = pinFixture();
  try {
    rmSync(join(dir, "harness/fixtures/templates/Dockerfile.golden"));
    assert.throws(() => collectFindings(dir), /Dockerfile\.golden/);
    const restored = pinFixture();
    try {
      edit(restored, ".githooks/pre-commit", (t) => t.replace("gitleaks_8.30.1_linux_x64.tar.gz", "gitleaks_$${GL_VERSION_UNSET}_linux_x64.tar.gz").replace(/GL_SHA256="[0-9a-f]{64}"/, 'GL_SHA256="$GL_SHA256"'));
      const findings = collectFindings(restored);
      assert.ok(findings.some((f) => f.includes(".githooks/pre-commit")), `a hook site whose literals stop resolving must be a finding: ${findings.join("; ")}`);
    } finally {
      rmSync(restored, { recursive: true, force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("drift simulation: a mutated temp copy of a pin site makes the parity check fail", () => {
  const cases = [
    ["the x64 digest of the afk template", "bin/lib/slice/tpl/Dockerfile.afk.tpl", (t) => t.replace(/GL_SHA256=[0-9a-f]{64}/, `GL_SHA256=${"0".repeat(64)}`), "Dockerfile.afk.tpl"],
    ["the arm64 digest of the gitleaks template", "bin/lib/slice/tpl/gitleaks.tpl", lastDigestOf("GL_SHA256="), "gitleaks.tpl"],
    ["the version of the gitleaks template", "bin/lib/slice/tpl/gitleaks.tpl", (t) => t.replace("GL_VERSION=8.30.1", "GL_VERSION=8.31.0"), "8.31.0"],
    ["the versions of the pre-commit hook", ".githooks/pre-commit", (t) => t.split("8.30.1").join("8.31.0"), "8.31.0"],
    ["the version of the image smoke", "bin/lib/image/imagebuild.sh", (t) => t.replace(/^GITLEAKS_VERSION=\S+$/m, "GITLEAKS_VERSION=8.20.0"), "8.20.0"],
    ["the digests of a golden render", "harness/fixtures/templates/Dockerfile.golden", (t) => t.replace(/GL_SHA256=[0-9a-f]{64}/g, `GL_SHA256=${"0".repeat(64)}`), "Dockerfile.golden"],
  ];
  for (const [label, rel, fn, needle] of cases) {
    const findings = mutated(rel, fn);
    assert.ok(
      findings.some((f) => f.includes(rel) && f.includes(needle)),
      `${label} must fail the parity check naming ${rel} and ${needle}: ${findings.join("; ")}`,
    );
  }
});

test("the owner itself is read from the locator, never restated by this suite", () => {
  const own = owner(ROOT);
  const spin = readFileSync(join(ROOT, "bin/lib/gitleakspin.sh"), "utf8");
  assert.ok(spin.includes(`GITLEAKS_VERSION=${own.version}`));
  for (const d of own.digests) assert.ok(spin.includes(d), "the owner's digests live in the file the locator names");
});