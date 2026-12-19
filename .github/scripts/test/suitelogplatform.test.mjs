import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const VERDICT = join(ROOT, ".github", "scripts", "suite-log-verdict.sh");

const PAIRS = [
  {
    file: ".github/scripts/test/procsample-linux.test.mjs",
    title: "every row the linux sampler builds carries the command its process runs",
    reason: "the sampler walks /proc only on linux",
    line: "ok 288 - every row the linux sampler builds carries the command its process runs # SKIP the sampler walks /proc only on linux and this file is the /proc half; on darwin readProcs runs ps and every row below would come from parsePs, which has carried cmd all along",
  },
  {
    file: ".github/scripts/test/procsample-linux.test.mjs",
    title: "sampling a tree that is dying never throws and never yields a half row",
    reason: "the sampler walks /proc only on linux",
    line: "ok 290 - sampling a tree that is dying never throws and never yields a half row # SKIP the sampler walks /proc only on linux and this file is the /proc half; on darwin readProcs runs ps and every row below would come from parsePs, which has carried cmd all along",
  },
  {
    file: "vito/cezar-image/test/cezarimage/cezarimage-forward.test.mjs",
    title: "a sibling on the run network is trusted",
    reason: "needs a linux run network",
    line: "ok 45 - a sibling on the run network is trusted: a write from a foreign source address is accepted # SKIP needs a linux run network — a foreign source address must bind inside 127.0.0.0/8, and only 127.0.0.1 is bindable here",
  },
  {
    file: ".github/scripts/test/suitecaps.test.mjs",
    title: "a heap blowup under SUITE_MEM_CAP_MB is named as the memory cap",
    reason: "needs the linux ulimit -v heap cap",
    line: "ok 12 - a heap blowup under SUITE_MEM_CAP_MB is named as the memory cap # SKIP needs the linux ulimit -v heap cap — RLIMIT_AS is not enforced here, so the blowup would never trip the cap",
  },
  {
    file: "guards/suitesupervisor.test.mjs",
    title: "a shard that leaves a detached writer fails the run naming it",
    reason: "this platform has no subreaper hand-off",
    line: "ok 2047 - a shard that leaves a detached writer fails the run naming it, keeps the results and reaps only after the join # SKIP this platform has no subreaper hand-off, and a detached writer's parent outlives it by about a millisecond, so a 50 ms sweep cannot see it",
  },
  {
    file: "guards/suitesupervisor.test.mjs",
    title: "#2021: the last line names every leaked process by pid",
    reason: "this platform has no subreaper hand-off",
    line: "ok 2059 - \\#2021: the last line names every leaked process by pid, test path and command, so a red exit needs no grep # SKIP this platform has no subreaper hand-off, and a detached writer's parent outlives it by about a millisecond, so a 50 ms sweep cannot see it",
  },
  {
    file: ".github/scripts/test/domainprogress.test.mjs",
    title: "a domain with no output but accruing CPU is not hung while it burns",
    reason: "this platform has no procfs",
    line: "ok 165 - a domain with no output but accruing CPU is not hung while it burns # SKIP this platform has no procfs, so the watchdog reads no CPU ticks and a burning domain reads as silent",
  },
  {
    file: "bin/test/entrypointtailnet.test.mjs",
    title: "#1332 an ambient TAILSCALE_AUTHKEY on the host changes nothing",
    reason: "the entrypoint is the linux image",
    line: "ok 1513 - \\#1332 an ambient TAILSCALE_AUTHKEY on the host changes nothing the entrypoint does # SKIP the entrypoint is the linux image, which writes a hardcoded /home/agent/.tmux.conf whenever tmux is on PATH",
  },
];

const PASSED = "ok 371 - \\#119: the fixture-file allowlist tolerates only the dummy token literals";

function tapLog(skipLines) {
  return `TAP version 13\n${PASSED}\n${skipLines.join("\n")}\n# tests ${394 + skipLines.length}\n# suites 0\n# pass 394\n# fail 0\n# cancelled 0\n# skipped ${skipLines.length}\n# todo 0\n`;
}

function verdictOn(platform, skipLines) {
  const dir = mkdtempSync(join(tmpdir(), "suitelog-"));
  const stub = mkdtempSync(join(tmpdir(), "suitelog-stub-"));
  try {
    writeFileSync(join(stub, "uname"), `#!/bin/sh\nprintf '%s\\n' ${platform}\n`);
    chmodSync(join(stub, "uname"), 0o755);
    const path = join(dir, "suite.log");
    writeFileSync(path, tapLog(skipLines));
    const r = spawnSync("bash", [VERDICT, "--no-bite", path], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${stub}:${process.env.PATH}` },
    });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(stub, { recursive: true, force: true });
  }
}

test("the stubbed uname is the only thing that differs, or the pair below proves nothing", () => {
  const linux = verdictOn("Linux", [PAIRS[0].line]);
  const darwin = verdictOn("Darwin", [PAIRS[0].line]);
  assert.equal(linux.status, 1, `on linux the stanza must RUN, so a skip there is a refusal; got ${linux.status}`);
  assert.equal(darwin.status, 0, `off linux the stanza's named-reason skip is by design; got ${darwin.status}: ${darwin.stderr}`);
  assert.notEqual(linux.status, darwin.status, "the two platforms answered identically, so the stub is not reaching the verdict and this pair is vacuous");
});

for (const { file, title, reason, line } of PAIRS) {
  test(`${title} is tolerated off linux`, () => {
    const r = verdictOn("Darwin", [line]);
    assert.equal(r.status, 0, `the named-reason skip is by design off linux; got ${r.status}: ${r.stderr}`);
    assert.match(r.stdout, /only by-design skips ran \(1x\)/, "the verdict must say what it tolerated and how many");
  });

  test(`${title} is refused ON linux, where it is supposed to run`, () => {
    const r = verdictOn("Linux", [line]);
    assert.notEqual(r.status, 0, "a platform allowance must not excuse the skip on the platform the test needs");
    assert.ok(r.stderr.includes(title), `the refused line must surface by its own title: ${r.stderr}`);
    assert.ok(!r.stdout.includes("only by-design skips ran"), "a refusal must not also report a tolerated skip");
  });

  test(`${file} still carries the reason the allowance matches`, () => {
    const src = readFileSync(join(ROOT, file), "utf8");
    assert.ok(src.includes(reason), `${file} no longer carries "${reason}", so its skip would no longer be tolerated and the suite would refuse for a reason nobody named`);
    assert.ok(src.includes(title), `${file} no longer carries the title the allowance matches, so the pair above no longer describes this test`);
  });
}

const PROVISIONED_TITLE = "tracks the live provisioned copy";
const PROVISIONED_LINE = `ok 2033 - Dockerfile ${PROVISIONED_TITLE} with the pins recovered from it (freshness) # SKIP the provisioned copy is not tracked: bin/init-repo.sh writes it, so a clean tree has nothing to compare against and the freshness of the live Dockerfile went unchecked`;

for (const platform of ["Linux", "Darwin"]) {
  test(`the untracked provisioned copy's skip is tolerated on ${platform} too, not only off linux`, () => {
    const r = verdictOn(platform, [PROVISIONED_LINE]);
    assert.equal(r.status, 0, `the provisioned Dockerfile is untracked, so a clean tree cannot run the freshness check on any platform; got ${r.status} on ${platform}: ${r.stderr}`);
    assert.match(r.stdout, /only by-design skips ran \(1x\)/, `the verdict must say what it tolerated and how many; got ${r.stdout}`);
  });

  test(`the provisioned copy's title without its reason is refused on ${platform}`, () => {
    const bare = PROVISIONED_LINE.replace(/ # SKIP .*$/, " # SKIP");
    const r = verdictOn(platform, [bare]);
    assert.notEqual(r.status, 0, `a reasonless skip of the freshness check carries no claim about the tree, so it must not ride the allowance on ${platform}`);
    assert.ok(r.stderr.includes(PROVISIONED_TITLE), `the refusal must name the line it refused: ${r.stderr}`);
  });
}

test("the reason without the freshness title is refused on every platform", () => {
  const orphan = "ok 99 - some unrelated guard # SKIP the provisioned copy is not tracked";
  for (const platform of ["Linux", "Darwin"]) {
    const r = verdictOn(platform, [orphan]);
    assert.notEqual(r.status, 0, `a borrowed reason must not license an unrelated test's skip on ${platform}`);
    assert.ok(r.stderr.includes("some unrelated guard"), `the refusal must name the line it refused: ${r.stderr}`);
  }
});

test("guards/templategolden-images.test.mjs still carries the freshness title, the reason and no silent return", () => {
  const src = readFileSync(join(ROOT, "guards", "templategolden-images.test.mjs"), "utf8");
  assert.ok(src.includes(PROVISIONED_TITLE), `the file no longer carries "${PROVISIONED_TITLE}", so the allowance matches nothing and the two freshness tests would refuse for a reason nobody named`);
  assert.ok(src.includes("the provisioned copy is not tracked"), "the skip reason the allowance matches is gone from the source");
  assert.equal(src.match(/freshnessSkip\("Dockerfile(?:\.afk)?"\)/g)?.length, 2, "both freshness tests must be registered with the skip option, or one of them reports a check it did not run");
  assert.ok(!/if \(!existsSync\(live\)\) return;/.test(src), "the silent return is back: a freshness check that did not run would read as a pass again");
});

test("an unexpected skip is still refused off linux", () => {
  const foreign = "ok 373 - some other guard # SKIP docker unavailable";
  const r = verdictOn("Darwin", [PAIRS[0].line, foreign]);
  assert.notEqual(r.status, 0, "tolerating two named stanzas must not open the gate to every skip");
  assert.ok(r.stderr.includes("some other guard"), `the foreign skip's own line must surface: ${r.stderr}`);
  assert.ok(!r.stderr.includes(PAIRS[0].title), `the tolerated stanza must not be reported as the refusal: ${r.stderr}`);
});

test("the stanza's title without its reason is refused off linux", () => {
  const bare = PAIRS[0].line.replace(/ # SKIP .*$/, " # SKIP");
  const r = verdictOn("Darwin", [bare]);
  assert.notEqual(r.status, 0, "a reasonless skip of a platform-gated test carries no claim about the host, so it must not ride the allowance");
  assert.ok(r.stderr.includes(PAIRS[0].title), "the refusal must name the line it refused");
});

test("the reason without the test's title is refused off linux", () => {
  const orphan = "ok 99 - some unrelated guard # SKIP needs a linux run network";
  const r = verdictOn("Darwin", [orphan]);
  assert.notEqual(r.status, 0, "a borrowed reason must not license an unrelated test's skip");
  assert.ok(r.stderr.includes("some unrelated guard"), "the refusal must name the line it refused");
});