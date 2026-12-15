import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeHome, runPimirrorScript, stubPi } from "./pimirror-helpers.mjs";

test("semver gate accepts X.Y.Z (+ optional prerelease/build) and refuses everything else", () => {
  const ok = ["1.3.0", "0.44.0", "10.20.30", "1.2.3-beta.1", "1.2.3+build.5", "1.2.3-rc.1+meta", "1.2.3-dev-local"];
  const bad = ["", "1.2", "v1.3.0", "latest", "1.2.3.4", "01.2.3", "0.0.0-local", "0.0.0-dev.42", "1.2.x"];
  const driver = [
    "set -u",
    "fail=0",
    ...ok.map((v) => `pimirror_semver_ok ${JSON.stringify(v)} || { printf 'SEMVER-REJECTED %s\\n' ${JSON.stringify(v)}; fail=1; }`),
    ...bad.map((v) => `if pimirror_semver_ok ${JSON.stringify(v)}; then printf 'SEMVER-ACCEPTED %s\\n' ${JSON.stringify(v)}; fail=1; fi`),
    "exit $fail",
  ].join("\n");
  const r = runPimirrorScript(driver);
  for (const v of ok) {
    assert.ok(!r.stdout.includes(`SEMVER-REJECTED ${v}\n`), `${v} must pass semver`);
  }
  for (const v of bad) {
    assert.ok(!r.stdout.includes(`SEMVER-ACCEPTED ${v}\n`), `${JSON.stringify(v)} must be refused`);
  }
  assert.equal(r.status, 0, `semver gate diverged:\n${r.stdout}`);
});

test("pkg_version reads the host agent-scope manifest; absent install prints empty, rc 0", () => {
  const dir = mkdtempSync(join(tmpdir(), "pimirror-"));
  try {
    const home = fakeHome(dir, { "pi-web-access": "0.44.0", "@shuhaowu/pi-tps-report": "2.1.0" });
    let r = runPimirrorScript(`pimirror_pkg_version "pi-web-access"`, { home });
    assert.equal(r.status, 0);
    assert.equal(r.stdout, "0.44.0\n");
    r = runPimirrorScript(`pimirror_pkg_version "@shuhaowu/pi-tps-report"`, { home });
    assert.equal(r.stdout, "2.1.0\n");
    r = runPimirrorScript(`v="$(pimirror_pkg_version "pi-not-there")"; test -z "$v"`, { home });
    assert.equal(r.status, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("cli_version extracts the semver from `pi --version`; missing pi yields empty", () => {
  const dir = mkdtempSync(join(tmpdir(), "pimirror-"));
  try {
    const stub = stubPi(dir, "1.3.0");
    let r = runPimirrorScript(`pimirror_cli_version`, { env: { PATH: `${stub}:${process.env.PATH}` } });
    assert.equal(r.status, 0);
    assert.equal(r.stdout, "1.3.0\n");
    r = runPimirrorScript(`v="$(pimirror_cli_version)"; test -z "$v"`, { noPi: true });
    assert.equal(r.status, 0, "absent pi must print empty and return 0");
    rmSync(join(stub, "pi"));
    writeFileSync(join(stub, "pi"), '#!/usr/bin/env bash\necho "v2.0.1 (abc123)"\n');
    chmodSync(join(stub, "pi"), 0o755);
    r = runPimirrorScript(`pimirror_cli_version`, { env: { PATH: `${stub}:${process.env.PATH}` } });
    assert.equal(r.stdout, "2.0.1\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("cli_pkg pins when the host version is detectable, falls back bare with a stderr note", () => {
  const dir = mkdtempSync(join(tmpdir(), "pimirror-"));
  try {
    const stub = stubPi(dir, "1.3.0");
    let r = runPimirrorScript(`pimirror_cli_pkg`, { env: { PATH: `${stub}:${process.env.PATH}` } });
    assert.equal(r.status, 0);
    assert.equal(r.stdout, "@earendil-works/pi-coding-agent@1.3.0\n");
    assert.equal(r.stderr, "", "a successful pin must be silent");
    r = runPimirrorScript(`pimirror_cli_pkg`, { noPi: true });
    assert.equal(r.status, 0);
    assert.equal(r.stdout, "@earendil-works/pi-coding-agent\n");
    assert.match(r.stderr, /not detectable/, "the bare fallback must announce itself on stderr");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("decorate pins every package from the host tree, preserving the quoted-token shape", () => {
  const dir = mkdtempSync(join(tmpdir(), "pimirror-"));
  try {
    const home = fakeHome(dir, {
      "pi-web-access": "0.44.0",
      "pi-agentsmd": "1.2.3",
      "@juicesharp/rpiv-ask-user-question": "0.9.1",
    });
    const r = runPimirrorScript(
      `pimirror_decorate_list '"pi-web-access" "pi-agentsmd" "@juicesharp/rpiv-ask-user-question" '`,
      { home },
    );
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, "", "a fully pinnable list must be silent");
    assert.equal(r.stdout, '"pi-web-access@0.44.0" "pi-agentsmd@1.2.3" "@juicesharp/rpiv-ask-user-question@0.9.1" \n',
      "quoted tokens with a trailing space (template byte-compat)");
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
    const once = runPimirrorScript(
      `pimirror_decorate_list '"pi-web-access@0.43.0" "@shuhaowu/pi-tps-report" '`,
      { home },
    );
    assert.equal(once.status, 0, once.stderr);
    assert.equal(once.stdout, '"pi-web-access@0.44.0" "@shuhaowu/pi-tps-report@2.1.0" \n');
    const twice = runPimirrorScript(`pimirror_decorate_list ${JSON.stringify(once.stdout.trimEnd())}`, { home });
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
    const r = runPimirrorScript(`pimirror_decorate_list '"pi-web-access" "pi-ghost" '`, { home });
    assert.equal(r.status, 0, "degraded pins must not fail the render");
    assert.equal(r.stdout, '"pi-web-access" "pi-ghost" \n');
    assert.match(r.stderr, /pi-web-access not pinned/, "non-semver host version noted");
    assert.match(r.stderr, /pi-ghost not pinned/, "missing host install noted");
    const bad = runPimirrorScript(`pimirror_decorate_list '"ok" rm -rf /'`);
    assert.notEqual(bad.status, 0, "unquoted tokens must be refused");
    assert.match(bad.stderr, /unexpected package token/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("decorate passes the empty-list placeholder through unchanged", () => {
  const r = runPimirrorScript(`pimirror_decorate_list '"" '`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '"" \n');
});

test("#528 decorate refuses a quoted token with shell-special characters (no injection through the pin)", () => {
  const r = runPimirrorScript(`pimirror_decorate_list '"bad;name" '`);
  assert.notEqual(r.status, 0, "a quoted token with shell metacharacters must be refused");
  assert.match(r.stderr, /unexpected package token/, "the refusal names the token shape");
  assert.equal(r.stdout, "", "nothing is emitted for a refused list");
});
