import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");

const EXEMPT = [];
const COVERAGE_ONLY = [];

const pkg = () => JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));

function extractGlobs(script) {
  return [...script.matchAll(/"([^"]+\.test\.mjs)"/g)].map((m) => m[1]);
}

function resolveGlob(glob) {
  const m = glob.match(/^(.*?)\/(?:\*\*\/)?\*\.test\.mjs$/);
  if (!m) return null;
  try {
    return readdirSync(join(ROOT, m[1]), { recursive: glob.includes("/**/") }).filter((f) => f.endsWith(".test.mjs")).map((f) => `${m[1]}/${f}`);
  } catch {
    return [];
  }
}

function globRejections(kind, globs) {
  const out = [];
  for (const g of globs) {
    const files = resolveGlob(g);
    if (files === null) out.push(`${kind} glob ${g}: not a <dir>/*.test.mjs glob (scripts/test-parallel.mjs refuses any other shape)`);
    else if (files.length === 0) out.push(`${kind} glob ${g}: matches no test file on disk (node --test prints 1..0 and exits 0 on an empty match, #619)`);
  }
  return out;
}

function supersetRejections(testGlobs, coverageGlobs, exempt) {
  const measured = new Set(coverageGlobs);
  const excused = new Set(exempt.map((e) => e.glob));
  const out = [];
  for (const g of testGlobs) {
    if (!excused.has(g) && !measured.has(g)) out.push(`test glob ${g}: the test script runs it, the coverage script does not measure it`);
  }
  return out;
}

function coverageOnlyRejections(testGlobs, coverageGlobs, allowlist) {
  const testSet = new Set(testGlobs);
  const allowGlobs = new Set(allowlist.map((e) => e.glob));
  const out = [];
  for (const g of coverageGlobs) {
    if (!testSet.has(g) && !allowGlobs.has(g)) out.push(`coverage glob ${g}: coverage-only, and not in the coverage-only allowlist`);
  }
  return out;
}

function exemptionRejections(testGlobs, exempt) {
  const testSet = new Set(testGlobs);
  const out = [];
  for (const e of exempt) {
    if (!e.because || !e.ticket) out.push(`exemption ${e.glob}: an exemption exists only with a because and a linked follow-up ticket`);
    else if (!testSet.has(e.glob)) out.push(`exemption ${e.glob}: stale, the test script runs no such glob`);
  }
  return out;
}

function allowlistRejections(coverageGlobs, allowlist) {
  const coverageSet = new Set(coverageGlobs);
  const out = [];
  for (const e of allowlist) {
    if (!e.because) out.push(`coverage-only allowlist entry ${e.glob}: an entry exists only with a because`);
    else if (!coverageSet.has(e.glob)) out.push(`coverage-only allowlist entry ${e.glob}: stale, the coverage script runs no such glob`);
  }
  return out;
}

function duplicateRejections(label, globs) {
  const seen = new Set();
  const out = [];
  for (const g of globs) {
    if (seen.has(g)) out.push(`${label} glob ${g}: listed twice`);
    seen.add(g);
  }
  return out;
}

function audit(scripts, exempt = EXEMPT, allowlist = COVERAGE_ONLY) {
  const testGlobs = extractGlobs(scripts.test);
  const coverageGlobs = extractGlobs(scripts.coverage);
  return [
    ...globRejections("test", testGlobs),
    ...globRejections("coverage", coverageGlobs),
    ...supersetRejections(testGlobs, coverageGlobs, exempt),
    ...coverageOnlyRejections(testGlobs, coverageGlobs, allowlist),
    ...exemptionRejections(testGlobs, exempt),
    ...allowlistRejections(coverageGlobs, allowlist),
    ...duplicateRejections("test", testGlobs),
    ...duplicateRejections("coverage", coverageGlobs),
  ];
}

test("#645 the coverage script's glob set covers the test script's glob set, every glob resolves on disk, no exemption and no allowlist entry is stale", () => {
  assert.deepEqual(audit(pkg().scripts), [], "the test and coverage glob sets have drifted");
});

test("#645 census freeze: the coverage list is the test list, in order, modulo the named exemption and coverage-only allowlist", () => {
  const s = pkg().scripts;
  const excused = new Set(EXEMPT.map((e) => e.glob));
  const allowed = new Set(COVERAGE_ONLY.map((e) => e.glob));
  assert.deepEqual(
    extractGlobs(s.coverage).filter((g) => !allowed.has(g)),
    extractGlobs(s.test).filter((g) => !excused.has(g)),
    "the coverage script's measured list must stay the test script's list in the same order (deliberate re-freeze to change it)",
  );
});

test("#645 mutation: a removed coverage glob is rejected, naming the suite", () => {
  const s = { ...pkg().scripts };
  s.coverage = s.coverage.replace(' "vito/back-end/test/**/*.test.mjs"', "");
  const rejections = audit(s);
  assert.ok(
    rejections.some((r) => r.includes("vito/back-end/test/**/*.test.mjs") && r.includes("the coverage script does not measure it")),
    `expected an unmeasured-suite rejection, got:\n${rejections.join("\n")}`,
  );
});

test("#645 mutation: an unexpected coverage-only glob is rejected, naming the glob", () => {
  const s = { ...pkg().scripts };
  s.coverage = `${s.coverage} "herdr/test/nosuchdir/*.test.mjs"`;
  const rejections = audit(s);
  assert.ok(
    rejections.some((r) => r.includes("herdr/test/nosuchdir/*.test.mjs") && r.includes("coverage-only, and not in the coverage-only allowlist")),
    `expected a coverage-only rejection, got:\n${rejections.join("\n")}`,
  );
});

test("#645 mutation: a glob matching no files is rejected for the test script and for the coverage script", () => {
  const s = { ...pkg().scripts };
  s.test = s.test.replace('"vmguard/test/**/*.test.mjs"', '"vmguard/test/nosuchdir/*.test.mjs"');
  s.coverage = s.coverage.replace('"herdr/test/**/*.test.mjs"', '"herdr/test/nosuchdir/*.test.mjs"');
  const rejections = audit(s);
  assert.ok(
    rejections.some((r) => r.startsWith("test glob") && r.includes("vmguard/test/nosuchdir/*.test.mjs") && r.includes("matches no test file on disk")),
    `expected an empty test-glob rejection, got:\n${rejections.join("\n")}`,
  );
  assert.ok(
    rejections.some((r) => r.startsWith("coverage glob") && r.includes("herdr/test/nosuchdir/*.test.mjs") && r.includes("matches no test file on disk")),
    `expected an empty coverage-glob rejection, got:\n${rejections.join("\n")}`,
  );
});

test("#645 mutation: an exemption naming a glob the test script does not run is rejected as stale", () => {
  const s = { ...pkg().scripts };
  const exempt = [{ glob: "ghost/test/*.test.mjs", because: "suite gone", ticket: "#999" }];
  const rejections = audit(s, exempt, COVERAGE_ONLY);
  assert.ok(
    rejections.some((r) => r.includes("ghost/test/*.test.mjs") && r.includes("stale, the test script runs no such glob")),
    `expected a stale-exemption rejection, got:\n${rejections.join("\n")}`,
  );
});

test("#645 mutation: an exemption without a because and a linked ticket is rejected", () => {
  const s = { ...pkg().scripts };
  const exempt = [{ glob: "vmguard/test/**/*.test.mjs", because: "", ticket: "" }];
  const rejections = audit(s, exempt, COVERAGE_ONLY);
  assert.ok(
    rejections.some((r) => r.includes("vmguard/test/**/*.test.mjs") && r.includes("only with a because and a linked follow-up ticket")),
    `expected an evidence-free-exemption rejection, got:\n${rejections.join("\n")}`,
  );
});

test("#645 mutation: a live exemption suppresses only its own glob's unmeasured rejection", () => {
  const s = { ...pkg().scripts };
  s.coverage = s.coverage.replace(' "vmguard/test/**/*.test.mjs"', "");
  const bare = audit(s);
  assert.ok(bare.some((r) => r.includes("vmguard/test/**/*.test.mjs") && r.includes("does not measure it")), bare.join("\n"));
  const excused = audit(s, [{ glob: "vmguard/test/**/*.test.mjs", because: "evidence on file", ticket: "#999" }], COVERAGE_ONLY);
  assert.deepEqual(excused, [], "a well-formed exemption must excuse exactly its own glob");
});

test("#645 mutation: a coverage-only allowlist entry without a because, or naming a glob the coverage script does not run, is rejected", () => {
  const s = { ...pkg().scripts };
  const noBecause = audit(s, EXEMPT, [{ glob: "vmguard/test/**/*.test.mjs", because: "" }]);
  assert.ok(
    noBecause.some((r) => r.includes("vmguard/test/**/*.test.mjs") && r.includes("an entry exists only with a because")),
    `expected a missing-because rejection, got:\n${noBecause.join("\n")}`,
  );
  const stale = audit(s, EXEMPT, [{ glob: "ghost/test/*.test.mjs", because: "once coverage-only" }]);
  assert.ok(
    stale.some((r) => r.includes("ghost/test/*.test.mjs") && r.includes("stale, the coverage script runs no such glob")),
    `expected a stale-allowlist rejection, got:\n${stale.join("\n")}`,
  );
});

test("#645 mutation: a duplicate glob in either script is rejected", () => {
  const s = { ...pkg().scripts };
  s.test = `${s.test} "vmguard/test/**/*.test.mjs"`;
  const rejections = audit(s);
  assert.ok(
    rejections.some((r) => r === "test glob vmguard/test/**/*.test.mjs: listed twice"),
    `expected a duplicate rejection, got:\n${rejections.join("\n")}`,
  );
});
