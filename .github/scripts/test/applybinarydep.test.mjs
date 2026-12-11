import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnBackstopMs } from "../../../harness/lib/spawnbackstop.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const SCRIPT = join(ROOT, ".github", "scripts", "apply-binary-dep.mjs");
const MANIFEST_REL = join("vito", "cezar", "lib", "tools.list");
const DEPS_REL = "deps.list";
const depsRowFor = (x, a) => `zanity pin=vito/cezar/lib/tools.list:^zanity\\|binary\\| source=gh-release assets=x86_64:${x},aarch64:${a} state=checked\n`;
const TARGET = "0.7.22";
const TAG = "v0.7.22";
const sha = (body) => createHash("sha256").update(body).digest("hex");
const OLD_X = "a".repeat(64);
const OLD_A = "b".repeat(64);
const ROWS = [
  "bash|apt|-|-|-|bash|-|-|-|-",
  `rg|release|15.2.0|15.2.0|BurntSushi/ripgrep|ripgrep-{v}-{arch}-unknown-linux-musl.tar.gz|rg|${"c".repeat(64)}|${"d".repeat(64)}|-`,
  `zanity|binary|0.7.19|v0.7.19|benomahony/zanity|zanity-linux-{arch}|-|${OLD_X}|${OLD_A}|-`,
  "gitleaks|custom|GITLEAKS_VERSION|-|-|-|-|-|-|version",
].join("\n") + "\n";
const NEW_LINE = `zanity|binary|${TARGET}|${TAG}|benomahony/zanity|zanity-linux-{arch}|-|${sha("body-x86_64")}|${sha("body-aarch64")}|-`;

const stub = (dir, name, body) => writeFileSync(join(dir, "bin", name), body, { mode: 0o755 });
const DIRS = [];

function writeStubs(dir) {
  writeFileSync(join(dir, "bin", "gh"), `#!/usr/bin/env node
const fs = require("fs");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.BIN_RECORD, "gh " + args.join(" ") + "\\n");
if (args[0] === "api") {
  const fix = JSON.parse(fs.readFileSync(process.env.BIN_GH_FIXTURE, "utf8"));
  if (fix.tag !== args[1].split("/").pop()) { process.stderr.write("gh: Not Found\\n"); process.exit(1); }
  process.stdout.write(JSON.stringify(fix) + "\\n");
  process.exit(0);
}
process.exit(2);
`, { mode: 0o755 });
  stub(dir, "curl", `#!/usr/bin/env node
const fs = require("fs");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.BIN_RECORD, "curl " + args.join(" ") + "\\n");
const dest = args[args.indexOf("-o") + 1];
const url = args[args.length - 1];
const bodies = JSON.parse(fs.readFileSync(process.env.BIN_CURL_BODIES, "utf8"));
const body = bodies[url.includes("aarch64") ? "aarch64" : "x86_64"];
if (body == null) process.exit(22);
fs.writeFileSync(dest, body);
`);
  stub(dir, "docker", `#!/usr/bin/env bash
echo "docker $*" >> "$BIN_RECORD"
[ "$1" = info ] && { echo "27.5.1"; exit 0; }
echo "\${BIN_DOCKER_OUT:-zanity ${TARGET}}"
`);
  stub(dir, "build-fake.sh", `#!/usr/bin/env bash
echo "build $*" >> "$BIN_RECORD"
mkdir -p tmp
[ "\${BIN_BUILD_FAIL:-0}" = 1 ] && exit 1
echo "RESULT: PASS vito-cezar:test0000abc" > tmp/build-vito-image.log
`);
}

function writeRelease(dir, bodies, gh) {
  writeFileSync(join(dir, "release.json"), JSON.stringify({
    tag: gh.tag,
    assets: [
      { name: `zanity-linux-x86_64`, digest: `sha256:${sha(bodies.x86_64 ?? "")}` },
      { name: `zanity-linux-aarch64`, digest: bodies.noDigest ? undefined : `sha256:${sha(bodies.aarch64 ?? "")}` },
    ].filter((a) => !(gh.dropAsset && a.name.includes(gh.dropAsset))),
  }));
}

function setup(bodies = { x86_64: "body-x86_64", aarch64: "body-aarch64" }, gh = { tag: TAG }) {
  const dir = mkdtempSync(join(tmpdir(), "applybin-"));
  DIRS.push(dir);
  const record = join(dir, "calls.log");
  mkdirSync(join(dir, "bin"), { recursive: true });
  mkdirSync(join(dir, "vito", "cezar", "lib"), { recursive: true });
  writeFileSync(join(dir, MANIFEST_REL), ROWS);
  writeFileSync(join(dir, DEPS_REL), depsRowFor(OLD_X, OLD_A));
  writeFileSync(join(dir, "bodies.json"), JSON.stringify(bodies));
  writeRelease(dir, bodies, gh);
  writeStubs(dir);
  const env = {
    HOME: dir, BIN_RECORD: record, BIN_CURL_BODIES: join(dir, "bodies.json"),
    BIN_GH_FIXTURE: join(dir, "release.json"), PATH: `${join(dir, "bin")}:${process.env.PATH}`,
  };
  return { dir, record, env };
}

function run(f, extra = [], env = {}) {
  return spawnSync(process.execPath, [SCRIPT, "--root", f.dir, "--build", join(f.dir, "bin", "build-fake.sh"), ...extra],
    { encoding: "utf8", env: { ...f.env, ...env }, timeout: spawnBackstopMs() });
}
const calls = (f) => (existsSync(f.record) ? readFileSync(f.record, "utf8") : "");
const manifest = (f) => readFileSync(join(f.dir, MANIFEST_REL), "utf8");
const deps = (f) => readFileSync(join(f.dir, DEPS_REL), "utf8");

test("#1446 a dry run prints the row it would rewrite and rewrites nothing", () => {
  const f = setup();
  const r = run(f, ["zanity", TARGET, "--dry-run"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, new RegExp(`new: ${NEW_LINE.replace(/[|{}.^*+?()[\]\\]/g, "\\$&")}`));
  assert.match(r.stdout, /nothing was rewritten/);
  assert.equal(manifest(f), ROWS);
  assert.doesNotMatch(calls(f), /build|docker run/);
});

test("#1446 a real apply rewrites only the moved row's version, tag and digests, rebuilds, and verifies in the container", () => {
  const f = setup();
  const r = run(f, ["zanity", TARGET]);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.equal(manifest(f), ROWS.replace(`zanity|binary|0.7.19|v0.7.19|benomahony/zanity|zanity-linux-{arch}|-|${OLD_X}|${OLD_A}|-`, NEW_LINE));
  assert.match(calls(f), /^build /m);
  assert.match(calls(f), new RegExp(`docker run --rm --entrypoint /bin/bash vito-cezar:test0000abc -c zanity --version`));
  assert.equal(deps(f), depsRowFor(sha("body-x86_64"), sha("body-aarch64")), "the index row keying the moved digests must move with it");
  assert.match(r.stdout, /applied: zanity 0\.7\.22 verified inside/);
});

test("#1801 an index row the manifest does not key, or one that cannot carry the pair, refuses before any write", () => {
  const variants = [
    { text: null, want: /deps\.list is not readable under --root/ },
    { text: `zanity pin=vito/cezar/lib/tools.list:^zanity\\|binary\\| source=gh-release assets=x86_64:${OLD_X} state=checked\n`, want: /keys 1 asset\(s\), but the vito\/cezar\/lib\/tools\.list row carries 2/ },
    { text: `zanity pin=vito/cezar/lib/tools.list:^zanity\\|binary\\| source=gh-release state=checked\n`, want: /carries no assets=/ },
  ];
  for (const v of variants) {
    const f = setup();
    if (v.text === null) rmSync(join(f.dir, DEPS_REL));
    else writeFileSync(join(f.dir, DEPS_REL), v.text);
    const r = run(f, ["zanity", TARGET]);
    assert.equal(r.status, 1, JSON.stringify(v.text));
    assert.match(r.stderr, v.want);
    assert.match(r.stderr, /nothing changed/);
    assert.equal(manifest(f), ROWS, "a refusal leaves the manifest exactly as it was");
    assert.doesNotMatch(calls(f), /build/);
  }
});

test("#1446 a download that hashes to something other than the API digest refuses with nothing changed", () => {
  const f = setup({ x86_64: "body-x86_64", aarch64: "tampered-bytes" });
  const rel = JSON.parse(readFileSync(join(f.dir, "release.json"), "utf8"));
  rel.assets.find((a) => a.name === "zanity-linux-aarch64").digest = `sha256:${sha("body-aarch64")}`;
  writeFileSync(join(f.dir, "release.json"), JSON.stringify(rel));
  const r = run(f, ["zanity", TARGET]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /sha256 mismatch .*aarch64|aarch64 .*sha256 mismatch/);
  assert.equal(manifest(f), ROWS);
  assert.doesNotMatch(calls(f), /build/);
});

test("#1446 a missing release tag, a missing asset or a missing digest field each refuse before any write", () => {
  for (const gh of [{ tag: "v9.9.9" }, { dropAsset: "aarch64" }, { noDigest: true }]) {
    const f = setup(undefined, gh);
    const r = run(f, ["zanity", TARGET]);
    assert.equal(r.status, 1, JSON.stringify(gh));
    assert.equal(manifest(f), ROWS);
    assert.doesNotMatch(calls(f), /build/);
  }
});

test("#1446 a row that is not release or binary is refused by name, and an unknown row names itself", () => {
  const f = setup();
  const custom = run(f, ["gitleaks", "8.0.0"]);
  assert.equal(custom.status, 1);
  assert.match(custom.stderr, /gitleaks.*kind custom.*rebuild/s);
  const missing = run(f, ["nosuchtool", "1.0.0"]);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /no row named nosuchtool/);
});

test("#1446 a failed rebuild restores the row, and a wrong in-container version refuses on the whole field", () => {
  const failed = setup();
  const r1 = run(failed, ["zanity", TARGET], { BIN_BUILD_FAIL: "1" });
  assert.equal(r1.status, 1);
  assert.match(r1.stderr, /rebuild failed .*restored/);
  assert.equal(manifest(failed), ROWS);

  const wrong = setup();
  const r2 = run(wrong, ["zanity", TARGET], { BIN_DOCKER_OUT: "zanity 0.7.2" });
  assert.equal(r2.status, 1);
  assert.match(r2.stderr, /wanted 0\.7\.22 as a whole field/);
  assert.equal(manifest(wrong), ROWS);
});

test("#1446 a row already at the target version is verified against its keyed digests, not rewritten", () => {
  const match = setup({ x86_64: "pre-bumped", aarch64: "pre-bumped" }, { tag: "v0.7.19" });
  const ok = run(match, ["zanity", "0.7.19", "--dry-run"]);
  assert.equal(ok.status, 1, "the keyed digests do not match the verified pair");
  assert.match(ok.stderr, /keyed digests do not match/);
  assert.equal(manifest(match), ROWS);

  const bodies = { x86_64: "pre-x", aarch64: "pre-a" };
  const good = setup(bodies, { tag: "v0.7.19" });
  const rows = ROWS.replace(OLD_X, sha(bodies.x86_64)).replace(OLD_A, sha(bodies.aarch64));
  writeFileSync(join(good.dir, MANIFEST_REL), rows);
  const r = run(good, ["zanity", "0.7.19"], { BIN_DOCKER_OUT: "zanity 0.7.19" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /already carries 0\.7\.19/);
  assert.match(r.stdout, /no rewrite needed/);
  assert.equal(manifest(good), rows);
  assert.match(calls(good), /^build /m);
});

test("#1446 a version that is not an exact MAJOR.MINOR.PATCH refuses before anything is read or downloaded", () => {
  const f = setup();
  for (const version of ["0.7", "latest", "^0.7.22"]) {
    const r = run(f, ["zanity", version]);
    assert.equal(r.status, 1, version);
    assert.match(r.stderr, /not an exact MAJOR\.MINOR\.PATCH/);
  }
  assert.equal(manifest(f), ROWS);
  assert.equal(existsSync(f.record), false);
});

test.after(() => { for (const d of DIRS) rmSync(d, { recursive: true, force: true }); });
