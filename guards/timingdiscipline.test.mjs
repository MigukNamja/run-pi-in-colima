import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const SELF = "guards/timingdiscipline.test.mjs";
const HANG_FLOOR_S = 30;
const JS_SLEEP = /setTimeout\(\s*[\w.$]+\s*,\s*([\d_]+)\s*\)/g;
const SH_SLEEP = /\bsleep\s+([\d_.]+)/g;
const ELAPSED = [
  /\b(?:took|elapsed\w*|wall\w*|dt|duration\w*)\s*(?:<=|>=|<|>)\s*\d/,
  /Date\.now\(\)\s*-\s*\w+\s*(?:<=|>=|<|>)\s*\d/,
];

const ALLOWED = {
  ".github/scripts/test/domainprogress.test.mjs": 1,
  ".github/scripts/test/noorphans.test.mjs": 9,
  ".github/scripts/test/suiteguard.test.mjs": 1,
  ".github/scripts/test/suiteheartbeat.test.mjs": 5,
  ".github/scripts/test/suitetelemetry.test.mjs": 1,
  ".github/scripts/test/verifylocal-lane.test.mjs": 3,
  "afk-run/test/afkqueue/afkqueue-baselineunknown.test.mjs": 1,
  "afk-run/test/afkqueue/afkqueue-probeunknown.test.mjs": 1,
  "bin/lib/slice/tpl/test/dockerfetch-template.test.mjs": 2,
  "bin/lib/test/afklogrotate.test.mjs": 2,
  "bin/lib/test/boundedrun.test.mjs": 2,
  "bin/lib/test/gitleakspin-bounds.test.mjs": 5,
  "bin/lib/test/gitleakspin-stubs.mjs": 1,
  "bin/lib/test/modelsup/helpers.mjs": 1,
  "bin/lib/test/modelsup/modelsup-lifecycle.test.mjs": 1,
  "bin/lib/test/modelsup/modelsup-preflight.test.mjs": 1,
  "bin/lib/test/zanitynotice.test.mjs": 2,
  "guards/cezargate/cezargate-slots.test.mjs": 2,
  "guards/suitesupervisor.test.mjs": 2,
  "herdr/test/herdrbroker/herdrbroker-frames.test.mjs": 1,
  "herdr/test/herdrrestore/herdrrestore-degraded.test.mjs": 2,
  "test/awaitcond.test.mjs": 1,
  "tui-run/test/tmuxwrap.test.mjs": 2,
  "vito/cezar-launch/test/cezar/cezar-fixture.mjs": 1,
  "vito/cezar-launch/test/cezar/cezar-truth.test.mjs": 2,
  "vito/cezar-launch/test/cezarlaunch/cezarlaunch-vmsize.test.mjs": 2,
  "vito/credential-proxy/test/vitoproxy/vitoproxy-main.test.mjs": 1,
  "vito/credential-proxy/test/vitoproxy/vitoproxy-server.test.mjs": 1,
};

const seconds = (raw) => Number(raw.replaceAll("_", ""));

export function findTimingOffenders(text) {
  const hits = [];
  text.split("\n").forEach((line, i) => {
    const n = i + 1;
    for (const m of line.matchAll(JS_SLEEP)) if (seconds(m[1]) < HANG_FLOOR_S * 1000) hits.push({ line: n, kind: "sleep" });
    for (const m of line.matchAll(SH_SLEEP)) if (seconds(m[1]) < HANG_FLOOR_S) hits.push({ line: n, kind: "sleep" });
    if (ELAPSED.some((re) => re.test(line))) hits.push({ line: n, kind: "elapsed" });
  });
  return hits;
}

const isTestFile = (p) => /\.mjs$/.test(p) && (/\.test\.mjs$/.test(p) || /(^|\/)test\//.test(p)) && p !== SELF;

function trackedTests() {
  return execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" }).split("\0").filter((p) => p && isTestFile(p));
}

const FIX =
  "wait on the condition with awaitCond (harness/lib/awaitcond.mjs) instead of a fixed sleep, and assert the bound's evidence (the signal, exit status, or message) instead of elapsed time; sleeps of 30 s or more used as hang stubs stay allowed";

function countsByFile() {
  const out = {};
  for (const p of trackedTests()) {
    const n = findTimingOffenders(readFileSync(resolve(ROOT, p), "utf8")).length;
    if (n) out[p] = n;
  }
  return out;
}

test("#1573: no test adds a fixed synchronisation sleep or an elapsed-time assert beyond its allow-list count", () => {
  const counts = countsByFile();
  const grown = Object.entries(counts).filter(([p, n]) => n > (ALLOWED[p] ?? 0));
  assert.deepEqual(grown, [], `new fixed wait or timing check — ${FIX}`);
});

test("#1573: the allow list only shrinks — a cleaned file lowers or drops its entry", () => {
  const counts = countsByFile();
  const stale = Object.entries(ALLOWED).filter(([p, n]) => (counts[p] ?? 0) < n);
  assert.deepEqual(stale, [], "lower or delete these allow-list entries: the offenders are gone");
});

test("#1573: the matcher sees fixed sleeps and elapsed asserts, underscore-aware, and spares hang stubs", () => {
  assert.equal(findTimingOffenders("await new Promise((r) => setTimeout(r, 500));").length, 1);
  assert.equal(findTimingOffenders("await new Promise((r) => setTimeout(r, 10_000));").length, 1);
  assert.equal(findTimingOffenders("assert.ok(took < 1000);").length, 1);
  assert.equal(findTimingOffenders("assert.ok(Date.now() - t0 >= 900);").length, 1);
  assert.equal(findTimingOffenders("sleep 0.5").length, 1);
  assert.equal(findTimingOffenders("sleep 30").length, 0);
  assert.equal(findTimingOffenders("setTimeout(r, 30_000)").length, 0);
  assert.equal(findTimingOffenders("const t = setTimeout(() => rej(), 15_000);").length, 0);
});
