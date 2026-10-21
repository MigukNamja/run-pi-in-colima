// Seam: bin/lib/pimirror.sh (ADR-0010, issue #153 Barrier A) — the host
// pi-state → image build pins module. The image installs exactly the host's
// pi CLI version and npm-package versions; those versions are rendered into
// the Dockerfiles at provision time and re-pinned at launch time by the
// launchers, so a host-side `pi update` / `pi update --extensions` changes
// the rendered bytes and the EXISTING image-input hash gate (ADR-0007)
// rebuilds the image on the next launch. No second freshness mechanism.
//
// Catches: decoration regressions (scope-safe version stripping, missing /
// non-semver host installs degrading to the bare floating form with a stderr
// note instead of failing), refresh byte-fidelity (the re-pinned lines must
// be byte-identical to what the installer's template render produces — the
// list keeps its trailing space, so `in <list> ; do` reproduces the
// template's two spaces), idempotence (a re-pin over a current file is a
// byte-no-op reporting "unchanged"), atomicity (a hard failure leaves the
// file untouched), shape guards (a missing install line — a Dockerfile
// rendered by an older installer — dies with the re-provision remedy),
// MODE=cli (AFK image: CLI line only) refusing to run in full mode against a
// loop-less Dockerfile, and the hash-gate integration: a bumped host version
// changes image_hash_compute's input bytes, an unchanged host does not.
// #157 adds the list-MEMBERSHIP seam: host_pkgs parses the host
// settings.json package set (data-availability rc semantics: an explicit
// empty array is data, an absent file/key is not), rendered_names re-parses
// the rendered list through the SAME version strip, and drift diffs the two
// — a NOTE (byte-no-op on the Dockerfile) naming both delta directions and
// the repo-owned-list remedy, silent on agreement and on nothing-to-compare.
// The wiring is pinned statically: bin/tui.sh calls drift, bin/afk.sh must
// NOT (ADR-0003: the AFK image bakes no extensions), and the provision
// report states the rule. Misses: real npm/registry behavior and the actual
// image build (stubs prove the byte contract, the host re-run is the
// load-bearing validation).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";

const LIB = resolve(import.meta.dirname, "..", "bin", "lib", "pimirror.sh");
const IMAGEBUILD = resolve(import.meta.dirname, "..", "bin", "lib", "imagebuild.sh");

// Runs a bash snippet with the real module sourced. `home` becomes $HOME so
// pimirror_pkg_version reads a fixture npm tree, never the developer's.
// `noPi` builds a PATH without the sandbox's own `pi` (keeps coreutils) so
// the absent-CLI fallback is exercisable.
function run(script, { home = tmpdir(), env = {}, noPi = false } = {}) {
  const full = [
    "set -euo pipefail",
    `source ${JSON.stringify(LIB)}`,
    script,
  ].join("\n");
  const pathEnv = noPi ? "/usr/bin:/bin" : process.env.PATH;
  return spawnSync("bash", ["-c", full], {
    encoding: "utf8",
    env: { ...process.env, HOME: home, PATH: pathEnv, ...env },
  });
}

// Builds a fake host agent-scope npm tree: HOME/.pi/agent/npm/node_modules/
// <pkg>/package.json with {"version": "..."}.
function fakeHome(dir, pkgs) {
  const home = join(dir, "home");
  for (const [pkg, ver] of Object.entries(pkgs)) {
    const d = join(home, ".pi", "agent", "npm", "node_modules", pkg);
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, "package.json"), JSON.stringify({ name: pkg, version: ver }) + "\n");
  }
  return home;
}

// The exact rendered shapes the installer's templates produce (template
// lines, byte-for-byte: the list renders with a trailing space, so the
// template's own ` ; do` yields TWO spaces before `; do`).
const cliLine = (spec) => `RUN npm install -g ${spec}`;
const listLine = (list) =>
  `RUN cd /home/agent && for p in ${list} ; do pi install "npm:$p" --no-approve || exit 1; done`;
const dockerfile = (list, cli = "@earendil-works/pi-coding-agent") =>
  [
    "FROM node:22-bookworm",
    "# Install pi coding agent (run as root before USER agent)",
    cliLine(cli),
    "",
    "# Extensions baked into the image at pi user scope.",
    listLine(list),
    "",
    'CMD ["sleep", "infinity"]',
    "",
  ].join("\n");

function makeDf(dir, name, content) {
  const p = join(dir, name);
  writeFileSync(p, content);
  return p;
}

// Writes a fixture host settings.json into a fake HOME (#157: the drift
// diff's host side reads $HOME/.pi/agent/settings.json).
function hostSettings(home, content) {
  const d = join(home, ".pi", "agent");
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, "settings.json"), content);
  return home;
}

// --- pimirror_semver_ok ------------------------------------------------------

test("semver gate accepts X.Y.Z (+ optional prerelease/build) and refuses everything else", () => {
  const ok = ["1.3.0", "0.44.0", "10.20.30", "1.2.3-beta.1", "1.2.3+build.5", "1.2.3-rc.1+meta", "1.2.3-dev-local"];
  const bad = ["", "1.2", "v1.3.0", "latest", "1.2.3.4", "01.2.3", "0.0.0-local", "0.0.0-dev.42", "1.2.x"];
  for (const v of ok) {
    const r = run(`pimirror_semver_ok ${JSON.stringify(v)}`);
    assert.equal(r.status, 0, `${v} must pass semver: ${r.stderr}`);
  }
  for (const v of bad) {
    const r = run(`if pimirror_semver_ok ${JSON.stringify(v)}; then exit 0; else exit 3; fi`);
    assert.equal(r.status, 3, `${JSON.stringify(v)} must be refused`);
  }
});

// --- pimirror_pkg_version ----------------------------------------------------

test("pkg_version reads the host agent-scope manifest; absent install prints empty, rc 0", () => {
  const dir = mkdtempSync(join(tmpdir(), "pimirror-"));
  try {
    const home = fakeHome(dir, { "pi-web-access": "0.44.0", "@shuhaowu/pi-tps-report": "2.1.0" });
    let r = run(`pimirror_pkg_version "pi-web-access"`, { home });
    assert.equal(r.status, 0);
    assert.equal(r.stdout, "0.44.0\n");
    r = run(`pimirror_pkg_version "@shuhaowu/pi-tps-report"`, { home });
    assert.equal(r.stdout, "2.1.0\n");
    // Missing install: empty stdout, rc 0 — the caller decides the fallback.
    r = run(`v="$(pimirror_pkg_version "pi-not-there")"; test -z "$v"`, { home });
    assert.equal(r.status, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- pimirror_cli_version / pimirror_cli_pkg ---------------------------------

test("cli_version extracts the semver from `pi --version`; missing pi yields empty", () => {
  const dir = mkdtempSync(join(tmpdir(), "pimirror-"));
  try {
    const stub = join(dir, "stub");
    mkdirSync(stub, { recursive: true });
    writeFileSync(join(stub, "pi"), '#!/usr/bin/env bash\necho "1.3.0"\n');
    chmodSync(join(stub, "pi"), 0o755);
    let r = run(`pimirror_cli_version`, { env: { PATH: `${stub}:${process.env.PATH}` } });
    assert.equal(r.status, 0);
    assert.equal(r.stdout, "1.3.0\n");
    r = run(`v="$(pimirror_cli_version)"; test -z "$v"`, { noPi: true });
    assert.equal(r.status, 0, "absent pi must print empty and return 0");
    // Output with a v-prefix and trailing build info still extracts.
    rmSync(join(stub, "pi"));
    writeFileSync(join(stub, "pi"), '#!/usr/bin/env bash\necho "v2.0.1 (abc123)"\n');
    chmodSync(join(stub, "pi"), 0o755);
    r = run(`pimirror_cli_version`, { env: { PATH: `${stub}:${process.env.PATH}` } });
    assert.equal(r.stdout, "2.0.1\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("cli_pkg pins when the host version is detectable, falls back bare with a stderr note", () => {
  const dir = mkdtempSync(join(tmpdir(), "pimirror-"));
  try {
    const stub = join(dir, "stub");
    mkdirSync(stub, { recursive: true });
    writeFileSync(join(stub, "pi"), '#!/usr/bin/env bash\necho "1.3.0"\n');
    chmodSync(join(stub, "pi"), 0o755);
    let r = run(`pimirror_cli_pkg`, { env: { PATH: `${stub}:${process.env.PATH}` } });
    assert.equal(r.status, 0);
    assert.equal(r.stdout, "@earendil-works/pi-coding-agent@1.3.0\n");
    assert.equal(r.stderr, "", "a successful pin must be silent");
    r = run(`pimirror_cli_pkg`, { noPi: true });
    assert.equal(r.status, 0);
    assert.equal(r.stdout, "@earendil-works/pi-coding-agent\n");
    assert.match(r.stderr, /not detectable/, "the bare fallback must announce itself on stderr");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- pimirror_decorate_list --------------------------------------------------

test("decorate pins every package from the host tree, preserving the quoted-token shape", () => {
  const dir = mkdtempSync(join(tmpdir(), "pimirror-"));
  try {
    const home = fakeHome(dir, {
      "pi-web-access": "0.44.0",
      "pi-agentsmd": "1.2.3",
      "@juicesharp/rpiv-ask-user-question": "0.9.1",
    });
    const r = run(
      `pimirror_decorate_list '"pi-web-access" "pi-agentsmd" "@juicesharp/rpiv-ask-user-question" '`,
      { home },
    );
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, "", "a fully pinnable list must be silent");
    assert.equal(
      r.stdout,
      '"pi-web-access@0.44.0" "pi-agentsmd@1.2.3" "@juicesharp/rpiv-ask-user-question@0.9.1" \n',
      "quoted tokens with a trailing space (template byte-compat)",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("decorate is idempotent and strips existing version suffixes scope-safely", () => {
  const dir = mkdtempSync(join(tmpdir(), "pimirror-"));
  try {
    const home = fakeHome(dir, {
      "pi-web-access": "0.44.0",
      "@shuhaowu/pi-tps-report": "2.1.0",
    });
    const once = run(
      `pimirror_decorate_list '"pi-web-access@0.43.0" "@shuhaowu/pi-tps-report" '`,
      { home },
    );
    assert.equal(once.status, 0, once.stderr);
    // The @scope's leading @ is a name character — only a trailing @<digits>
    // is a version; the scope name survives the strip.
    assert.equal(once.stdout, '"pi-web-access@0.44.0" "@shuhaowu/pi-tps-report@2.1.0" \n');
    const twice = run(`pimirror_decorate_list ${JSON.stringify(once.stdout.trimEnd())}`, { home });
    assert.equal(twice.status, 0, twice.stderr);
    assert.equal(twice.stdout, once.stdout, "decorate(decorate(x)) == decorate(x)");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("decorate degrades to bare (with a stderr note) for missing installs and non-semver versions", () => {
  const dir = mkdtempSync(join(tmpdir(), "pimirror-"));
  try {
    const home = fakeHome(dir, { "pi-web-access": "0.0.0-local" });
    const r = run(`pimirror_decorate_list '"pi-web-access" "pi-ghost" '`, { home });
    assert.equal(r.status, 0, "degraded pins must not fail the render");
    assert.equal(r.stdout, '"pi-web-access" "pi-ghost" \n');
    assert.match(r.stderr, /pi-web-access not pinned/, "non-semver host version noted");
    assert.match(r.stderr, /pi-ghost not pinned/, "missing host install noted");
    // Malformed tokens (unquoted garbage) ARE a hard error: corrupt Dockerfile.
    const bad = run(`pimirror_decorate_list '"ok" rm -rf /'`);
    assert.notEqual(bad.status, 0, "unquoted tokens must be refused");
    assert.match(bad.stderr, /unexpected package token/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("decorate passes the empty-list placeholder through unchanged", () => {
  // NPM_EXTENSIONS=() renders the placeholder as "" — a token, not an error.
  const r = run(`pimirror_decorate_list '"" '`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '"" \n');
});

// --- pimirror_refresh ---------------------------------------------------------

test("refresh (full) re-pins both install lines byte-identically to the template render", () => {
  const dir = mkdtempSync(join(tmpdir(), "pimirror-"));
  try {
    const home = fakeHome(dir, { "pi-web-access": "0.44.0", "pi-agentsmd": "1.2.3" });
    const stub = join(dir, "stub");
    mkdirSync(stub, { recursive: true });
    writeFileSync(join(stub, "pi"), '#!/usr/bin/env bash\necho "1.3.0"\n');
    chmodSync(join(stub, "pi"), 0o755);
    const before = dockerfile('"pi-web-access@0.43.0" "pi-agentsmd" ');
    const df = makeDf(dir, "Dockerfile", before);
    const r = run(`pimirror_refresh ${JSON.stringify(df)} full`, {
      home,
      env: { PATH: `${stub}:${process.env.PATH}` },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "changed\n");
    const after = readFileSync(df, "utf8");
    // Byte-exact against the shapes the installer's render produces: two
    // spaces before `; do`, pinned CLI spec, pinned list tokens.
    assert.equal(
      after,
      dockerfile('"pi-web-access@0.44.0" "pi-agentsmd@1.2.3" ', "@earendil-works/pi-coding-agent@1.3.0"),
      "re-pinned bytes must equal a fresh template render",
    );
    // Untracked-lines (everything else) untouched — check a marker line.
    assert.ok(after.includes('CMD ["sleep", "infinity"]'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("refresh is idempotent: second run over a current file reports unchanged", () => {
  const dir = mkdtempSync(join(tmpdir(), "pimirror-"));
  try {
    const home = fakeHome(dir, { "pi-web-access": "0.44.0" });
    const stub = join(dir, "stub");
    mkdirSync(stub, { recursive: true });
    writeFileSync(join(stub, "pi"), '#!/usr/bin/env bash\necho "1.3.0"\n');
    chmodSync(join(stub, "pi"), 0o755);
    const df = makeDf(dir, "Dockerfile", dockerfile('"pi-web-access@0.44.0" ', "@earendil-works/pi-coding-agent@1.3.0"));
    const bytes1 = readFileSync(df);
    const r = run(`pimirror_refresh ${JSON.stringify(df)} full`, {
      home,
      env: { PATH: `${stub}:${process.env.PATH}` },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "unchanged\n", "a current file must not be rewritten");
    assert.ok(readFileSync(df).equals(bytes1), "unchanged must be a byte-no-op");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("refresh (cli mode) patches only the CLI line — the AFK image has no loop", () => {
  const dir = mkdtempSync(join(tmpdir(), "pimirror-"));
  try {
    const home = tmpdir(); // no packages needed
    const stub = join(dir, "stub");
    mkdirSync(stub, { recursive: true });
    writeFileSync(join(stub, "pi"), '#!/usr/bin/env bash\necho "2.0.0"\n');
    chmodSync(join(stub, "pi"), 0o755);
    const before = [
      "FROM node:22-bookworm",
      cliLine("@earendil-works/pi-coding-agent"),
      'CMD ["sleep", "infinity"]',
      "",
    ].join("\n");
    const df = makeDf(dir, "Dockerfile.afk", before);
    const r = run(`pimirror_refresh ${JSON.stringify(df)} cli`, {
      env: { PATH: `${stub}:${process.env.PATH}` },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "changed\n");
    assert.equal(
      readFileSync(df, "utf8"),
      ["FROM node:22-bookworm", cliLine("@earendil-works/pi-coding-agent@2.0.0"), 'CMD ["sleep", "infinity"]', ""].join("\n"),
    );
    // cli mode against the INTERACTIVE file (has a loop line): the loop line
    // is deliberately left alone — only afk's `full` caller would need it.
    const interactive = makeDf(dir, "Dockerfile", dockerfile('"pi-web-access@0.43.0" '));
    const r2 = run(`pimirror_refresh ${JSON.stringify(interactive)} cli`, {
      env: { PATH: `${stub}:${process.env.PATH}` },
    });
    assert.equal(r2.status, 0, r2.stderr);
    assert.ok(readFileSync(interactive, "utf8").includes('"pi-web-access@0.43.0"'), "cli mode must not touch the loop line");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("full mode against a loop-less Dockerfile dies loudly (wrong mode for the shape)", () => {
  const dir = mkdtempSync(join(tmpdir(), "pimirror-"));
  try {
    const df = makeDf(dir, "Dockerfile.afk", dockerfile("", "@earendil-works/pi-coding-agent").replace(/^RUN cd .*\n/m, ""));
    const before = readFileSync(df);
    const r = run(`pimirror_refresh ${JSON.stringify(df)} full`);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /extension install line not found/);
    assert.match(r.stderr, /bin\/init-repo\.sh/);
    assert.ok(readFileSync(df).equals(before), "file untouched on failure");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("refresh dies on a missing install line or missing file, leaving the tree untouched", () => {
  const dir = mkdtempSync(join(tmpdir(), "pimirror-"));
  try {
    // Corrupt interactive shape (CLI line stripped): hard error, no write.
    const corrupt = makeDf(dir, "corrupt", dockerfile('"pi-web-access@0.43.0" ').replace(/^RUN npm install -g .*\n/m, ""));
    const bytes = readFileSync(corrupt);
    let r = run(`pimirror_refresh ${JSON.stringify(corrupt)} full`);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /pi CLI install line not found/);
    assert.ok(readFileSync(corrupt).equals(bytes), "atomicity: a failed refresh must not write");

    r = run(`pimirror_refresh ${JSON.stringify(join(dir, "nope"))} full`);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /missing — run bin\/init-repo\.sh/);

    // Bad mode token refused before touching anything.
    const df = makeDf(dir, "Dockerfile", dockerfile('"pi-web-access@0.43.0" '));
    const b2 = readFileSync(df);
    r = run(`pimirror_refresh ${JSON.stringify(df)} wat`);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /mode must be full\|cli/);
    assert.ok(readFileSync(df).equals(b2));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("host version bump changes the hash-gate input bytes; unchanged host does not (ADR-0007 integration)", () => {
  const dir = mkdtempSync(join(tmpdir(), "pimirror-"));
  try {
    const stub = join(dir, "stub");
    mkdirSync(stub, { recursive: true });
    writeFileSync(join(stub, "pi"), '#!/usr/bin/env bash\necho "1.3.0"\n');
    chmodSync(join(stub, "pi"), 0o755);
    const df = makeDf(dir, "Dockerfile", dockerfile('"pi-web-access@0.43.0" '));
    const hash = (home) =>
      run(
        [
          `source ${JSON.stringify(IMAGEBUILD)}`,
          `pimirror_refresh ${JSON.stringify(df)} full >/dev/null`,
          `image_hash_compute ${JSON.stringify(df)}`,
        ].join("\n"),
        { home, env: { PATH: `${stub}:${process.env.PATH}` } },
      );
    const h1 = hash(fakeHome(join(dir, "h1"), { "pi-web-access": "0.44.0" }));
    assert.equal(h1.status, 0, h1.stderr);
    const h2 = hash(fakeHome(join(dir, "h2"), { "pi-web-access": "0.44.0" }));
    assert.equal(h2.stdout, h1.stdout, "same host state → same hash (no spurious rebuild)");
    const h3 = hash(fakeHome(join(dir, "h3"), { "pi-web-access": "0.45.0" }));
    assert.notEqual(h3.stdout, h1.stdout, "host drift → hash changes → the gate rebuilds");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- ADR-0010 render stamps: the stale-template guard -----------------------
// The rendered Dockerfiles are untracked and re-pinned in place (never
// re-rendered at launch), so a pull that changes bin/lib/tpl/Dockerfile*.tpl
// without a re-provision would otherwise build a stale-structure image
// silently. The installer stamps each render with the template's sha256;
// the launchers refuse a stamp that no longer matches the shipped constant.

test("stamp constants match the actual templates (CI-enforced freshness)", () => {
  const lib = readFileSync(LIB, "utf8");
  for (const [tpl, constant] of [
    ["Dockerfile.tpl", "PIMIRROR_TPL_SHA_DOCKERFILE"],
    ["Dockerfile.afk.tpl", "PIMIRROR_TPL_SHA_DOCKERFILE_AFK"],
  ]) {
    const actual = createHash("sha256").update(readFileSync(resolve(import.meta.dirname, "..", "bin", "lib", "tpl", tpl))).digest("hex");
    const m = lib.match(new RegExp(`${constant}="([0-9a-f]{64})"`));
    assert.ok(m, `pimirror.sh must carry the ${constant} constant`);
    assert.equal(m[1], actual, `${constant} drifted from bin/lib/tpl/${tpl} — re-derive it in the same commit as the template change`);
  }
});

test("stamp_append is idempotent and stamp_ok matches / refuses / fails on a missing stamp", () => {
  const dir = mkdtempSync(join(tmpdir(), "pimirror-"));
  try {
    const df = makeDf(dir, "Dockerfile", dockerfile('"pi-web-access@0.44.0" '));
    const sha = "a".repeat(64);
    let r = run(`pimirror_stamp_append ${JSON.stringify(df)} Dockerfile.tpl ${sha}`);
    assert.equal(r.status, 0, r.stderr);
    const one = readFileSync(df, "utf8").match(/# ADR-0010 render stamp: tpl Dockerfile\.tpl sha256:a{64}/g);
    assert.equal(one?.length, 1, "exactly one stamp line after append");
    // Idempotent: a second append never doubles the stamp.
    r = run(`pimirror_stamp_append ${JSON.stringify(df)} Dockerfile.tpl ${sha}`);
    assert.equal(r.status, 0, r.stderr);
    const two = readFileSync(df, "utf8").match(/# ADR-0010 render stamp:/g);
    assert.equal(two?.length, 1, "re-append strips before writing — never two stamp lines");
    // Match, mismatch, and missing-stamp refusals.
    r = run(`pimirror_stamp_ok ${JSON.stringify(df)} ${sha}`);
    assert.equal(r.status, 0, r.stderr);
    r = run(`pimirror_stamp_ok ${JSON.stringify(df)} ${"b".repeat(64)}`);
    assert.equal(r.status, 1, "a stale stamp must refuse (rc 1)");
    assert.match(r.stderr, /rendered from an older template.*bin\/init-repo\.sh/);
    const bare = makeDf(dir, "Bare", dockerfile('"pi-web-access@0.44.0" '));
    r = run(`pimirror_stamp_ok ${JSON.stringify(bare)} ${sha}`);
    assert.equal(r.status, 1, "a missing stamp (pre-stamp installer render) must refuse");
    assert.match(r.stderr, /stamp: none/);
    r = run(`pimirror_stamp_ok ${JSON.stringify(join(dir, "absent"))} ${sha}`);
    assert.equal(r.status, 1, "a missing file must refuse, not crash");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the stamp survives a refresh (passthrough) and lands in the hash inputs", () => {
  const dir = mkdtempSync(join(tmpdir(), "pimirror-"));
  try {
    const home = fakeHome(dir, { "pi-web-access": "0.44.0" });
    const stub = join(dir, "stub");
    mkdirSync(stub, { recursive: true });
    writeFileSync(join(stub, "pi"), '#!/usr/bin/env bash\necho "1.3.0"\n');
    chmodSync(join(stub, "pi"), 0o755);
    const sha = "c".repeat(64);
    const df = makeDf(dir, "Dockerfile", dockerfile('"pi-web-access@0.43.0" ') + `# ADR-0010 render stamp: tpl Dockerfile.tpl sha256:${sha} — template changed? run bin/init-repo.sh\n`);
    const r = run(`pimirror_refresh ${JSON.stringify(df)} full`, { home, env: { PATH: `${stub}:${process.env.PATH}` } });
    assert.equal(r.status, 0, r.stderr);
    const after = readFileSync(df, "utf8");
    assert.ok(after.includes(`sha256:${sha}`), "the stamp line must pass through a re-pin untouched");
    assert.ok(after.includes('"pi-web-access@0.44.0"'), "the re-pin still applies around the stamp");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- list-membership drift (#157) --------------------------------------------
// The image's package LIST is repo-owned (NPM_EXTENSIONS in bin/init-repo.sh);
// only the versions mirror the host. A host-side pi install/remove between
// provisions never reaches the image through the re-pin — drift() is the
// launcher's note about it. A note, never a build trigger: the Dockerfile
// bytes must not move.

test("#157 host_pkgs parses the settings.json package set: scheme + version stripped, scope-safe, sibling keys ignored", () => {
  const dir = mkdtempSync(join(tmpdir(), "pimirror-"));
  try {
    const home = hostSettings(
      join(dir, "h"),
      [
        "{",
        '  "theme": "dark",',
        '  "packages": [',
        '    "npm:pi-web-access@0.44.0",',
        '    "npm:@shuhaowu/pi-tps-report@0.1.2",',
        '    "pi-agentsmd",',
        '    "git+https://example.com/x.git"',
        '  ],',
        '  "count": 4,',
        '  "note": "packages mentioned in prose must not leak"',
        "}",
        "",
      ].join("\n"),
    );
    const r = run("pimirror_host_pkgs", { home });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.stdout.split("\n").filter(Boolean), [
      "pi-web-access",
      "@shuhaowu/pi-tps-report",
      "pi-agentsmd",
      // non-npm specs pass through: they can never match the rendered list,
      // which is exactly the drift the note reports
      "git+https://example.com/x.git",
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#157 host_pkgs rc semantics: explicit empty array is data (rc 0, empty); absent file and missing key are not (rc 1)", () => {
  const dir = mkdtempSync(join(tmpdir(), "pimirror-"));
  try {
    const empty = hostSettings(join(dir, "empty"), '{"packages": []}\n');
    const r0 = run("pimirror_host_pkgs", { home: empty });
    assert.equal(r0.status, 0, r0.stderr);
    assert.equal(r0.stdout, "", "an explicit empty packages array means the host removed everything — data, not absence");

    const noKey = hostSettings(join(dir, "nokey"), '{"theme": "dark"}\n');
    const r1 = run("pimirror_host_pkgs", { home: noKey });
    assert.equal(r1.status, 1, "no packages key = nothing to compare, not an empty set");
    assert.equal(r1.stdout, "");
    assert.match(r1.stderr, /no packages key in .*settings\.json — drift check skipped/, "disablement is visible — a schema rename must not silence the check silently");

    const r2 = run("pimirror_host_pkgs", { home: join(dir, "absent") });
    assert.equal(r2.status, 1, "absent settings.json = nothing to compare");
    assert.equal(r2.stdout, "");
    assert.equal(r2.stderr, "", "an absent file is a normal degraded host — silent");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#157 PIMIRROR_HOST_SETTINGS override: tests and probes never need to touch a live HOME", () => {
  const dir = mkdtempSync(join(tmpdir(), "pimirror-"));
  try {
    const settings = join(dir, "my-settings.json");
    writeFileSync(settings, '{"packages": ["npm:pi-web-access@0.44.0"]}\n');
    const r = run(`PIMIRROR_HOST_SETTINGS=${JSON.stringify(settings)} pimirror_host_pkgs`, { home: join(dir, "empty-home") });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.stdout.split("\n").filter(Boolean), ["pi-web-access"], "the override wins over HOME");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#157 rendered_names re-parses the rendered list through the shared strip; empty placeholder is empty; missing line dies with the remedy", () => {
  const dir = mkdtempSync(join(tmpdir(), "pimirror-"));
  try {
    const df = makeDf(dir, "Dockerfile", dockerfile('"pi-web-access@0.44.0" "@shuhaowu/pi-tps-report@0.1.2" '));
    const r = run(`pimirror_rendered_names ${JSON.stringify(df)}`, { home: dir });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.stdout.split("\n").filter(Boolean), ["pi-web-access", "@shuhaowu/pi-tps-report"]);

    const emptyList = makeDf(dir, "Dockerfile-empty", dockerfile('"" '));
    const r2 = run(`pimirror_rendered_names ${JSON.stringify(emptyList)}`, { home: dir });
    assert.equal(r2.status, 0, r2.stderr);
    assert.equal(r2.stdout, "");

    const shapeDrift = makeDf(dir, "Dockerfile-bad", "FROM node:22-bookworm\n");
    const r3 = run(`pimirror_rendered_names ${JSON.stringify(shapeDrift)}`, { home: dir });
    assert.equal(r3.status, 1, "a Dockerfile without the install line is shape drift");
    assert.match(r3.stderr, /run bin\/init-repo\.sh to re-render/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#157 drift: same set (versions aside) is 'same' — membership only, versions never fire the note", () => {
  const dir = mkdtempSync(join(tmpdir(), "pimirror-"));
  try {
    const home = hostSettings(
      join(dir, "h"),
      '{"packages": ["npm:pi-web-access@0.99.0", "npm:@shuhaowu/pi-tps-report"]}\n',
    );
    const df = makeDf(dir, "Dockerfile", dockerfile('"pi-web-access@0.44.0" "@shuhaowu/pi-tps-report@0.1.2" '));
    const before = readFileSync(df);
    const r = run(`pimirror_drift ${JSON.stringify(df)}`, { home });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "same");
    assert.equal(r.stderr, "", "agreement is silent — the note fires on membership drift only");
    assert.ok(before.equals(readFileSync(df)), "drift is a note, never a build trigger: the Dockerfile bytes must not move");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#157 drift: a host-side ADD is named with the repo-owned-list remedy (not 'just re-run init-repo.sh')", () => {
  const dir = mkdtempSync(join(tmpdir(), "pimirror-"));
  try {
    const home = hostSettings(
      join(dir, "h"),
      '{"packages": ["npm:pi-web-access@0.44.0", "npm:pi-newpkg@1.0.0"]}\n',
    );
    const df = makeDf(dir, "Dockerfile", dockerfile('"pi-web-access@0.44.0" '));
    const before = readFileSync(df);
    const r = run(`pimirror_drift ${JSON.stringify(df)}`, { home });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "drift");
    assert.match(r.stderr, /pi-newpkg/);
    assert.match(r.stderr, /NPM_EXTENSIONS in bin\/init-repo\.sh/);
    assert.match(r.stderr, /re-run bin\/init-repo\.sh/);
    assert.ok(!/just re-run/.test(r.stderr), "the remedy must name the array edit — a bare re-run cannot pick up a new package");
    assert.ok(before.equals(readFileSync(df)), "byte-no-op: the note must not rebuild");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#157 drift: a host-side REMOVE is named, and both directions fire together", () => {
  const dir = mkdtempSync(join(tmpdir(), "pimirror-"));
  try {
    const home = hostSettings(
      join(dir, "h"),
      '{"packages": ["npm:@shuhaowu/pi-tps-report@0.1.2", "npm:pi-newpkg@1.0.0"]}\n',
    );
    const df = makeDf(dir, "Dockerfile", dockerfile('"pi-web-access@0.44.0" "@shuhaowu/pi-tps-report@0.1.2" '));
    const r = run(`pimirror_drift ${JSON.stringify(df)}`, { home });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "drift");
    assert.match(r.stderr, /no longer on your host: pi-web-access/);
    assert.match(r.stderr, /missing from the image: pi-newpkg/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#157 drift: explicit empty host array is drift (everything removed); absent file and missing key are 'same'", () => {
  const dir = mkdtempSync(join(tmpdir(), "pimirror-"));
  try {
    const df = makeDf(dir, "Dockerfile", dockerfile('"pi-web-access@0.44.0" '));

    const empty = hostSettings(join(dir, "empty"), '{"packages": []}\n');
    const r0 = run(`pimirror_drift ${JSON.stringify(df)}`, { home: empty });
    assert.equal(r0.status, 0, r0.stderr);
    assert.equal(r0.stdout.trim(), "drift");
    assert.match(r0.stderr, /no longer on your host: pi-web-access/);

    const noKey = hostSettings(join(dir, "nokey"), '{"theme": "dark"}\n');
    const r1 = run(`pimirror_drift ${JSON.stringify(df)}`, { home: noKey });
    assert.equal(r1.status, 0, r1.stderr);
    assert.equal(r1.stdout.trim(), "same");

    const r2 = run(`pimirror_drift ${JSON.stringify(df)}`, { home: join(dir, "absent") });
    assert.equal(r2.status, 0, r2.stderr);
    assert.equal(r2.stdout.trim(), "same");
    assert.equal(r2.stderr, "");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#157 wiring: bin/tui.sh calls the drift check; bin/afk.sh must NOT (ADR-0003: the AFK image bakes no extensions); the provision report states the rule", () => {
  const tui = readFileSync(resolve(import.meta.dirname, "..", "bin", "tui.sh"), "utf8");
  assert.match(tui, /pimirror_drift "\$DF"/, "the interactive launcher diffs host settings.json against the rendered list");
  assert.match(tui, /ADR-0003/, "the AFK-skip rationale must live at the call site");

  const afk = readFileSync(resolve(import.meta.dirname, "..", "bin", "afk.sh"), "utf8");
  assert.doesNotMatch(afk, /pimirror_drift/, "the AFK image has no extension list to drift (ADR-0003 pruned stock)");

  const slice = readFileSync(resolve(import.meta.dirname, "..", "bin", "lib", "interactiveslice.sh"), "utf8");
  assert.match(slice, /NPM_EXTENSIONS in bin\/init-repo\.sh/, "the provision report states that the list is repo-owned (#157 option 3)");
});
