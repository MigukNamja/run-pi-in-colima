import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runPathFiles, scanText, scanTree } from "../harness/lib/rundownloads.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const ALLOW = JSON.parse(readFileSync(resolve(ROOT, ".github/scripts/run-download-allowlist.json"), "utf8"));

test("#841 every allowlist entry names a run-path file, a count, a fate and a real reason", () => {
  for (const e of ALLOW.entries) {
    assert.ok(runPathFiles(ROOT).includes(e.file), `${e.file} is not a scanned run-path file`);
    assert.ok(Number.isInteger(e.count) && e.count > 0, `${e.file} ${e.label}: count must be a positive integer`);
    assert.ok(["remove", "keep"].includes(e.fate), `${e.file} ${e.label}: fate must be remove or keep`);
    assert.ok(typeof e.reason === "string" && e.reason.length >= 30, `${e.file} ${e.label}: the reason is data and must say why`);
  }
});

test("#841 the run path fetches exactly what the allowlist names — a new download fails, a removed one forces the entry out", () => {
  const found = scanTree(ROOT);
  const want = {};
  for (const e of ALLOW.entries) (want[e.file] ??= {})[e.label] = e.count;
  const problems = [];
  for (const f of new Set([...Object.keys(found), ...Object.keys(want)])) {
    for (const l of new Set([...Object.keys(found[f] ?? {}), ...Object.keys(want[f] ?? {})])) {
      const have = found[f]?.[l] ?? 0;
      const allowed = want[f]?.[l] ?? 0;
      if (have > allowed) problems.push(`${f}: ${have - allowed} new ${l} fetch(es) on the AFK run path — bake the tool into the image instead (#841), or justify an allowlist entry`);
      if (have < allowed) problems.push(`${f}: allowlist says ${allowed} ${l} but ${have} remain — lower the count or delete the entry in .github/scripts/run-download-allowlist.json`);
    }
  }
  assert.deepEqual(problems, []);
});

test("#841 the scanner flags a reintroduced downloader of every kind", () => {
  const bad = [
    'npx --yes tsx .sandcastle/main.mts',
    'npx tsx x.mts',
    'npx dependency-cruiser src',
    'npx depcruise -c cfg.cjs src',
    'npx --no tsx x.mts',
    '  npm ci --no-audit',
    'curl -fsSL https://example.com/x | sh',
    'wget https://example.com/x',
    'apt-get install -y jq',
    'pip install repowise',
    'docker pull alpine',
    'docker run --rm img true',
    '  docker run --rm --network none --entrypoint sh img',
    'git clone https://example.com/r',
    'gh release download v1',
    'bash bin/lib/safeinstall.sh linux ci',
  ];
  for (const line of bad) assert.ok(scanText(line).length > 0, `must flag: ${line}`);
});

test("#841 the scanner passes the local-only forms and message text", () => {
  const good = [
    'npx --offline --no tsx .sandcastle/main.mts',
    'printf "%s\\n" "run npm ci by hand"',
    'die "curl is missing"',
    'docker run --pull=never img',
    'docker run --rm --pull=never --entrypoint sh img',
  ];
  for (const line of good) assert.deepEqual(scanText(line), [], `must pass: ${line}`);
});

test("#841 the allowlist never grows against the base branch — a bumped count or a new entry fails even when the tree matches it", (t) => {
  const ref = spawnSync("git", ["rev-parse", "--verify", "origin/main"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(ref.status, 0, "origin/main does not resolve in this checkout, so the allowlist ratchet has no base to grow against — run git fetch origin main:refs/remotes/origin/main, then re-run");
  const onBase = spawnSync("git", ["cat-file", "-e", "origin/main:.github/scripts/run-download-allowlist.json"], { cwd: ROOT, encoding: "utf8" });
  if (onBase.status !== 0) {
    t.skip("origin/main carries no .github/scripts/run-download-allowlist.json — this range introduces or renames it, so there is no base count to grow against");
    return;
  }
  const show = spawnSync("git", ["show", "origin/main:.github/scripts/run-download-allowlist.json"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(show.status, 0, `the base allowlist read failed on a ref that resolves and carries the file: ${show.stderr}`);
  const base = new Map(JSON.parse(show.stdout).entries.map((e) => [`${e.file}\0${e.label}`, e.count]));
  const coveredBy893 = new Set([
    "bin/lib/slice/afkslicelib/renderbuild.sh\0npx-fetch",
    "package.json\0npx-fetch",
    "afk-run/src/afksync/afksync-gates.mjs\0safeinstall",
    ".sandcastle/afksync/afksync-gates.mjs\0safeinstall",
    ".sandcastle/proxylifecycle/proxylifecycle-smoke.mjs\0wget",
  ]);
  const grown = ALLOW.entries
    .filter((e) => !(coveredBy893.has(`${e.file}\0${e.label}`) && e.count === 1))
    .filter((e) => e.count > (base.get(`${e.file}\0${e.label}`) ?? 0))
    .map((e) => `${e.file} ${e.label}: ${e.count} against a base of ${base.get(`${e.file}\0${e.label}`) ?? 0}`);
  assert.deepEqual(grown, []);
});

test("#841 npx --offline --no with tsx absent exits non-zero and never reaches a registry", () => {
  const dir = mkdtempSync(join(tmpdir(), "npxno-"));
  try {
    writeFileSync(join(dir, "package.json"), '{"name":"x","version":"1.0.0"}');
    const r = spawnSync("npx", ["--offline", "--no", "tsx", "nofile.mts"], {
      cwd: dir,
      encoding: "utf8",
      env: { ...process.env, npm_config_registry: "http://127.0.0.1:9", npm_config_fetch_retries: "0", npm_config_cache: join(dir, "cache"), PATH: process.env.PATH.split(":").filter((p) => !/node_modules\/\.bin/.test(p)).join(":") },
    });
    assert.notEqual(r.status, 0, "a missing tsx must refuse");
    assert.doesNotMatch(`${r.stdout}${r.stderr}`, /ECONNREFUSED|ETIMEDOUT/, "the refusal is local, not a failed registry fetch");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#841 the launcher refuses before the runner when node_modules/.bin/tsx is absent, and never asks npx", () => {
  const src = readFileSync(join(ROOT, "bin", "afk.sh"), "utf8");
  const guard = src.indexOf("[[ -x node_modules/.bin/tsx ]] || die");
  const run = src.indexOf("npx --offline --no tsx .sandcastle/main.mts");
  assert.ok(guard > 0 && run > guard, "the local-tsx check precedes the runner launch");
});

test("#892 the gitleaks release-tag read is refused unless the named allowance is set, and no launcher sets it", () => {
  const lib = readFileSync(join(ROOT, "bin", "lib", "gitleakspin.sh"), "utf8");
  assert.match(lib, /gitleakspin_refresh\(\) \{\n  local [^\n]+\n  \[\[ "\$\{GITLEAKS_PIN_ALLOW_FETCH:-\}" = 1 \]\] \|\| return 0/);
  for (const f of ["bin/afk.sh", "bin/tui.sh", "bin/lib/slice/tpl/afk.sh.tpl", "bin/lib/slice/tpl/tui.sh.tpl"]) {
    assert.doesNotMatch(readFileSync(join(ROOT, f), "utf8"), /GITLEAKS_PIN_ALLOW_FETCH/, f);
  }
});
