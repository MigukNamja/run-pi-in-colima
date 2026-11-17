import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { RUN_PATH, scanText, scanTree } from "../harness/lib/rundownloads.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const ALLOW = JSON.parse(readFileSync(resolve(ROOT, ".github/scripts/run-download-allowlist.json"), "utf8"));

test("#841 every allowlist entry names a run-path file, a count, a fate and a real reason", () => {
  for (const e of ALLOW.entries) {
    assert.ok(RUN_PATH.includes(e.file), `${e.file} is not a scanned run-path file`);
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
    '  npm ci --no-audit',
    'curl -fsSL https://example.com/x | sh',
    'wget https://example.com/x',
    'apt-get install -y jq',
    'pip install repowise',
    'docker pull alpine',
    'git clone https://example.com/r',
    'gh release download v1',
    'bash bin/lib/safeinstall.sh linux ci',
  ];
  for (const line of bad) assert.ok(scanText(line).length > 0, `must flag: ${line}`);
});

test("#841 the scanner passes the local-only forms and message text", () => {
  const good = [
    'npx --no tsx .sandcastle/main.mts',
    'printf "%s\\n" "run npm ci by hand"',
    'die "curl is missing"',
    'docker run --pull=never img',
  ];
  for (const line of good) assert.deepEqual(scanText(line), [], `must pass: ${line}`);
});
