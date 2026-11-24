import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { readAllFiles } from "../../../harness/lib/readall.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const VERDICT = join(ROOT, ".github", "scripts", "suite-log-verdict.sh");
const WORKFLOWS = join(ROOT, ".github", "workflows");
const ACTION = join(ROOT, ".github", "actions", "install-gitleaks", "action.yml");
const TEST_YML = join(WORKFLOWS, "test.yml");
const SECRET_YML = join(WORKFLOWS, "secret-scan.yml");
const MACOS_YML = join(WORKFLOWS, "macos.yml");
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

const RUN = (biteLine, skipped) => `TAP version 13
# Subtest: context-file check migrates onto the word-bounded token matcher (#62)
ok 370 - context-file check migrates onto the word-bounded token matcher (#62)
${biteLine}
# tests 394
# suites 0
# pass ${skipped ? 393 : 394}
# fail 0
# cancelled 0
# skipped ${skipped ? 1 : 0}
# todo 0
`;

const PASSED =
  "ok 371 - \\#119: the fixture-file allowlist tolerates only the dummy token literals";
const SKIPPED =
  "ok 371 - \\#119: the fixture-file allowlist tolerates only the dummy token literals # SKIP gitleaks not installed — the secret-scan CI workflow runs this check for real";
const AFKDOCTOR_STANZA =
  "ok 372 - the opt-in E2E stanza skips with a named reason and exit 0 # SKIP skip: launchctl unavailable — the E2E stanza needs a real scheduler host with a running docker (colima)";

function runWithSkips(skipLines) {
  return `TAP version 13
ok 370 - context-file check migrates onto the word-bounded token matcher (#62)
${PASSED}
${skipLines.join("\n")}
# tests ${394 + skipLines.length}
# suites 0
# pass 394
# fail 0
# cancelled 0
# skipped ${skipLines.length}
# todo 0
`;
}

function verdict(log, args = []) {
  const dir = mkdtempSync(join(tmpdir(), "suitelog-"));
  try {
    const path = join(dir, "suite.log");
    if (log !== null) writeFileSync(path, log);
    const r = spawnSync("bash", [VERDICT, ...args, path], { encoding: "utf8" });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("the verdict accepts a run in which the bite test passed", () => {
  const r = verdict(RUN(PASSED, false));
  assert.equal(r.status, 0, `expected a pass, got ${r.status}: ${r.stderr}`);
});

test("the verdict accepts the unescaped spelling CI emitted for the same test", () => {
  const r = verdict(RUN(PASSED.replace("\\#119", "#119"), false));
  assert.equal(r.status, 0, `expected a pass, got ${r.status}: ${r.stderr}`);
});

test("the verdict refuses a run whose bite test skipped, and says why", () => {
  const r = verdict(RUN(SKIPPED, true));
  assert.notEqual(r.status, 0, "a skipped bite test must not pass this job");
  assert.match(r.stderr, /skipped/i, "the reason must name the skip");
  assert.match(r.stderr, /gitleaks not installed/, "and quote the skip's own line");
});

test("the verdict tolerates exactly one by-design skip: the #355 afkdoctor opt-in stanza", () => {
  const r = verdict(runWithSkips([AFKDOCTOR_STANZA]));
  assert.equal(r.status, 0, `the stanza's named-reason skip is by design (scheduler-only E2E); got ${r.status}: ${r.stderr}`);
  assert.match(r.stdout, /only the by-design opt-in skip ran/, "the verdict must say what it tolerated");
});

test("the verdict refuses any other skip alongside the tolerated stanza, and names the foreign one", () => {
  const foreign = "ok 373 - some other guard # SKIP docker unavailable";
  const r = verdict(runWithSkips([AFKDOCTOR_STANZA, foreign]));
  assert.notEqual(r.status, 0, "a foreign skip must not ride in behind the tolerated one");
  assert.match(r.stderr, /some other guard/, "the foreign skip's own line must surface");
  assert.ok(!r.stderr.includes("opt-in E2E stanza"), "the tolerated stanza must not be reported as a refusal");
});

test("#560 the verdict refuses a run with a failed test, quoting the failing line and the fail count", () => {
  const log = `TAP version 13
${PASSED}
not ok 380 - host: the fixture's assertion failed
# tests 394
# suites 0
# pass 393
# fail 1
# cancelled 0
# skipped 0
# todo 0
`;
  const r = verdict(log);
  assert.notEqual(r.status, 0, "a red suite must never be reported as green");
  assert.match(r.stderr, /a test failed/);
  assert.match(r.stderr, /not ok 380 - host: the fixture's assertion failed/);
  assert.match(r.stderr, /# fail 1/);
});

test("#560 a nonzero # fail count refuses even when no not-ok line survives the log", () => {
  const log = `TAP version 13
${PASSED}
# tests 394
# suites 0
# pass 393
# fail 2
# cancelled 0
# skipped 0
# todo 0
`;
  const r = verdict(log);
  assert.notEqual(r.status, 0, "the summary alone must be enough to refuse");
  assert.match(r.stderr, /# fail 2/);
});

test("the verdict is fail-closed about a summary that counts skips the log never details", () => {
  const log = `TAP version 13
${PASSED}
# tests 394
# suites 0
# pass 393
# fail 0
# cancelled 0
# skipped 1
# todo 0
`;
  const r = verdict(log);
  assert.notEqual(r.status, 0, "a counted-but-undetailed skip must not pass");
  assert.match(r.stderr, /no skip line was found/, "the mismatch must be named");
});

test("the verdict refuses a run that never reached the bite test", () => {
  const r = verdict(RUN("# (the bite test is absent from this log)", false));
  assert.notEqual(r.status, 0, "an absent bite test must not pass this job");
  assert.match(r.stderr, /#119/, "the reason must name the test");
});

test("the verdict is fail-closed: a log it cannot read as TAP is a failure", () => {
  const missing = verdict(null);
  assert.notEqual(missing.status, 0, "a missing file must not pass this job");
  const empty = verdict("");
  assert.notEqual(empty.status, 0, "an empty file must not pass this job");
  const untap = verdict("ok 1 - something\n");
  assert.notEqual(untap.status, 0, "output with no TAP summary must not pass this job");
});

test("#619 the verdict refuses a zero-test summary in both variants — node prints 1..0 and exits 0 when a glob matches nothing, so an empty mount reported PASS", () => {
  const log = `TAP version 13
1..0
# tests 0
# suites 0
# pass 0
# fail 0
# cancelled 0
# skipped 0
# todo 0
`;
  const bite = verdict(log);
  assert.notEqual(bite.status, 0, "an empty suite must not pass the bite variant");
  assert.match(bite.stderr, /the suite ran no tests/, "the finding must be named");
  const nobite = verdict(log, ["--no-bite"]);
  assert.notEqual(nobite.status, 0, "an empty suite must not pass the --no-bite variant — #593's empty mount reported PASS there");
  assert.match(nobite.stderr, /the suite ran no tests/, "the finding must be named there too");
  assert.match(nobite.stderr, /# tests 0/, "the refusal must quote the summary line it refuses");
});

test("#619 a --no-bite suite with tests still passes — the floor refuses only the zero-test summary", () => {
  const log = `TAP version 13
ok 1 - a domain test
# tests 1
# suites 0
# pass 1
# fail 0
# cancelled 0
# skipped 0
# todo 0
`;
  const r = verdict(log, ["--no-bite"]);
  assert.equal(r.status, 0, `a one-test --no-bite suite must pass, got ${r.status}: ${r.stderr}`);
});

test("test.yml installs gitleaks before the suite and refuses a skip afterwards", () => {
  const yml = readFileSync(TEST_YML, "utf8");
  const install = yml.indexOf("./.github/actions/install-gitleaks");
  const suite = yml.indexOf("npm test -- --test-reporter=tap");
  const verdictAt = yml.indexOf("suite-log-verdict.sh");
  assert.ok(install > -1, "the job must install the pinned gitleaks (#139)");
  assert.ok(suite > install, "the install must come BEFORE the suite runs");
  assert.ok(verdictAt > suite, "the job must read the suite log after the suite runs");
  assert.match(yml, /--test-reporter=tap/, "the log this verdict parses must be pinned to TAP, not left to the default reporter");
});

test("macos.yml runs the same suite under the same no-skip verdict on the host the product ships to (#366)", () => {
  const yml = readFileSync(MACOS_YML, "utf8");
  assert.match(yml, /runs-on: macos-latest/, "the job must run on macOS — ubuntu alone never executes the BSD toolchain, bash 3.2, or Homebrew's PATH that #366 spent eight waves discovering");
  assert.match(yml, /npm test -- --test-reporter=tap/, "the same TAP-pinned suite invocation as test.yml — the verdict parses the log, so the format is part of the contract");
  assert.match(yml, /suite-log-verdict\.sh "\$RUNNER_TEMP\/suite\.log"/, "the same verdict, unrelaxed: a macOS-only skip is a test not measuring the host, exactly the shape #366 closed out");
  assert.match(yml, /brew install bash gitleaks/, "the runner installs the host toolchain (bash >= 4.2 for the tracer, gitleaks for the #119 bite test) — without it the verdict refuses the bashcov and bite-test skips, and a relaxed verdict would hide a host that measures less than the human's");
  const suite = yml.indexOf("npm test -- --test-reporter=tap");
  assert.ok(yml.indexOf("brew install") < suite, "the toolchain installs before the suite runs");
  assert.ok(yml.indexOf("run: npm ci") < suite, "dependencies install before the suite runs");
  assert.ok(yml.indexOf("suite-log-verdict.sh") > suite, "the verdict reads the log after the suite runs");
  assert.doesNotMatch(yml, /issues:\s*write/, "read-only: the escalation stays scoped to the tripwire's workflow");
});

test("the gitleaks pin lives once under .github/, and exactly the gitleaks workflows install it", () => {
  const asset = /gitleaks_(\d+\.\d+\.\d+)_linux_x64\.tar\.gz/;
  const sha = /\b([0-9a-f]{64})\b/g;
  const action = readFileSync(ACTION, "utf8");
  assert.ok(asset.test(action) && sha.test(action), `the composite action must carry the version and sha256 (${ACTION})`);
  const names = readdirSync(WORKFLOWS).sort();
  const texts = readAllFiles(ROOT, names.map((wf) => join(".github", "workflows", wf)));
  const textOf = (wf) => texts.get(join(".github", "workflows", wf)).toString("utf8");
  for (const wf of names) {
    assert.ok(!asset.test(textOf(wf)), `${wf} must not carry its own copy of the pin — use ./.github/actions/install-gitleaks`);
  }
  const GITLEAKS_USERS = ["secret-scan.yml", "test.yml"];
  const installing = names
    .filter((wf) => textOf(wf).includes("./.github/actions/install-gitleaks"))
    .sort();
  assert.deepEqual(
    installing,
    GITLEAKS_USERS,
    "exactly test.yml and secret-scan.yml must install gitleaks — a workflow silently dropping the install (or an unneeded one adding it) must fail here",
  );
});

test("the pin agrees with the install hint the local gate prints, from the canonical pin (#498)", () => {
  const pin = readPin();
  const hook = readFileSync(HOOK, "utf8");
  const action = readFileSync(ACTION, "utf8");
  assert.ok(action.includes(`gitleaks_${pin.version}_linux_x64.tar.gz`), `action.yml must carry the canonical version ${pin.version}`);
  assert.ok(action.includes(pin.x64), "action.yml must carry the canonical x64 sha256");
  assert.match(hook, new RegExp(`v${pin.version.replace(/\./g, "\\.")}`), `.githooks/pre-commit must name v${pin.version}`);
  assert.match(hook, new RegExp(`gitleaks_${pin.version.replace(/\./g, "\\.")}_linux_x64`), ".githooks/pre-commit must name the same asset");
  assert.ok(hook.includes(pin.x64), ".githooks/pre-commit must carry the same sha256 as CI");
});

test("both Dockerfiles bake the same gitleaks pin the canonical module pins (#497 cross-pin, #498 canonical source)", () => {
  const pin = readPin();
  const imagebuild = readFileSync(join(ROOT, "bin", "lib", "image", "imagebuild.sh"), "utf8");
  assert.match(imagebuild, new RegExp(`GITLEAKS_VERSION=${pin.version.replace(/\./g, "\\.")}`), "the smoke's expected version must track the canonical pin");
  const gitleaksTpl = readFileSync(join(ROOT, "bin", "lib", "slice", "tpl", "gitleaks.tpl"), "utf8");
  const dockerfileAfkTpl = readFileSync(join(ROOT, "bin", "lib", "slice", "tpl", "Dockerfile.afk.tpl"), "utf8");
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
    ["action.yml", readFileSync(ACTION, "utf8"), ["version", "x64"]],
    [".githooks/pre-commit", readFileSync(HOOK, "utf8"), ["version", "x64", "arm64"]],
    ["gitleaks.tpl", readFileSync(join(ROOT, "bin", "lib", "slice", "tpl", "gitleaks.tpl"), "utf8"), ["version", "x64", "arm64"]],
    ["Dockerfile.afk.tpl", readFileSync(join(ROOT, "bin", "lib", "slice", "tpl", "Dockerfile.afk.tpl"), "utf8"), ["version", "x64", "arm64"]],
    ["bin/lib/image/imagebuild.sh", readFileSync(join(ROOT, "bin", "lib", "image", "imagebuild.sh"), "utf8"), ["version"]],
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
  const hook = readFileSync(HOOK, "utf8");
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
      const r = spawnSync("bash", [HOOK], {
        env: { PATH: path, HOME: home, PI_CODING_AGENT: "1" },
        encoding: "utf8",
      });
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
    const r = spawnSync("bash", [HOOK], {
      env: { PATH: `${stubBin}:/usr/bin:/bin`, HOME: home, PI_CODING_AGENT: "1" },
      encoding: "utf8",
    });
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
