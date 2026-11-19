/**
 * #505: the freshness census — the suite's two (freshness) pins are
 * exactly report.sh's skip pattern and its REPORT_FRESHNESS_TITLES
 * disclosure, delivered through NODE_OPTIONS so node's filter alone
 * excludes them.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { ROOT, SCRIPT, fixture, green, run } from "./report-helpers.mjs";

const FRESHNESS_PINS = [
  "Dockerfile.afk tracks the live provisioned copy with the pin recovered from it (freshness)",
  "Dockerfile tracks the live provisioned copy with the pins recovered from it (freshness)",
];

function suiteTestFiles() {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  const globs = [...pkg.scripts.test.matchAll(/"([^"]*\/\*\*\/\*\.test\.mjs)"/g)].map((m) => m[1]);
  assert.ok(globs.length >= 5, `package.json's test script lost its glob list — the census derives the suite's files from it: ${pkg.scripts.test}`);
  return globs.flatMap((g) => {
    const dir = resolve(ROOT, g.slice(0, -"**/*.test.mjs".length));
    return readdirSync(dir, { recursive: true })
      .filter((e) => e.endsWith(".test.mjs"))
      .map((e) => join(dir, e));
  });
}

function suiteTestTitles() {
  const re = /(?<=^|\s)(?:test|it)(?:\.(?:only|skip|todo|concurrent))?\(\s*(["'`])((?:\\.|(?!\1).)*)\1/g;
  return suiteTestFiles().flatMap((f) =>
    [...readFileSync(f, "utf8").matchAll(re)].map((m) => ({ file: f, title: m[2].replace(/\\(["'`])/g, "$1") })),
  );
}

test("#505 census: report.sh's (freshness) skip pattern and its disclosure list cover exactly the suite's two freshness pins, no more and no fewer", () => {
  const census = suiteTestTitles();
  assert.ok(census.length > 1000, `the census found only ${census.length} titles — the suite-file derivation broke`);
  const fresh = census.filter((t) => t.title.endsWith("(freshness)"));
  assert.deepEqual(
    fresh.map((t) => t.title).sort(),
    [...FRESHNESS_PINS].sort(),
    "the suite's (freshness) census drifted: a freshness test was renamed or untagged (a stale host render would silently re-enter report runs) or a new (freshness)-tagged test appeared (report.sh's skip pattern would silently exclude it) — update the census here together with bin/report.sh's skip pattern and its REPORT_FRESHNESS_TITLES disclosure",
  );
  const src = readFileSync(SCRIPT, "utf8");
  const deliveryCount = [...src.matchAll(/--test-skip-pattern=/g)].length;
  assert.equal(
    deliveryCount,
    2,
    "the escaped pattern must appear exactly twice in report.sh — once in the NODE_OPTIONS delivery into the suite run, once in the SUMMARY disclosure naming the mechanism; any other placement (e.g. a --test-skip-pattern flag appended after npm's file globs) is parsed by node as a positional argument and never reaches the test runner's filter (proven on node v22.23.3: 1705 tests ran with the flag trailing, 1703 with NODE_OPTIONS), so it would only look like the mechanism",
  );
  assert.ok(
    /NODE_OPTIONS=[^\n]*--test-skip-pattern=/.test(src),
    "the skip pattern must ride NODE_OPTIONS into the suite run — see the count assertion above for why the trailing-flag channel is inert",
  );
  const assignMatch = src.match(/--test-skip-pattern=((?:\\\\|\\\$|[^\s"'])+)/);
  assert.ok(assignMatch, "bin/report.sh lost its --test-skip-pattern delivery — the freshness pins would run in report runs and a stale host render would turn the whole 8-minute report red");
  const pattern = new RegExp(assignMatch[1].replace(/\\\\/g, "\\").replace(/\\\$/g, "$"));
  assert.deepEqual(
    fresh.filter((t) => pattern.test(t.title)).map((t) => t.title).sort(),
    [...FRESHNESS_PINS].sort(),
    "the pattern that reaches node's filter no longer matches exactly the two freshness pins — an unescaped (freshness) is a regex group matching names ending in 'freshness', not '(freshness)', so the pins would run again and a renamed pin would silently re-enter report runs",
  );
  const stray = census.filter((t) => !t.title.endsWith("(freshness)") && pattern.test(t.title));
  assert.deepEqual(
    stray.map((t) => `${t.file}: ${t.title}`),
    [],
    "the skip pattern matches a test that is not (freshness)-tagged — that test would be silently excluded from report runs without belonging to this guarded class",
  );
  const listMatch = src.match(/^REPORT_FRESHNESS_TITLES="([^"]*)"$/m);
  assert.ok(listMatch, "bin/report.sh lost its REPORT_FRESHNESS_TITLES disclosure list — the summary would no longer name the excluded checks");
  const listed = listMatch[1].split("; ");
  assert.deepEqual(
    listed.sort(),
    [...FRESHNESS_PINS].sort(),
    "the disclosure list must name exactly the two freshness pins — a reader of SUMMARY.md would otherwise be misled about which checks a report run skips",
  );
});

test("#505: the (freshness) skip pattern rides the suite invocation's NODE_OPTIONS into node's filter and keeps the freshness pin out of the TAP stream", () => {
  const f = fixture({ probe: true });
  try {
    const out = join(f.dir, "reports");
    const r = run(["--only", "tests", "--out", out], green(f));
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /PASS tests/, "the suite step stays green with the skip pattern in place");
    assert.equal(
      readFileSync(join(f.dir, "bin", "npm-args.txt"), "utf8"),
      "test\n",
      "npm's trailing args carry nothing — the runner hardcodes the TAP reporter (a forwarded duplicate made node refuse before any test loaded, #649) and the pattern rides NODE_OPTIONS, since trailing flags after npm's file globs never reach node's filter",
    );
    const nodeOptions = readFileSync(join(f.dir, "bin", "node-options.txt"), "utf8").trimEnd();
    assert.ok(
      nodeOptions.endsWith("--test-skip-pattern=\\(freshness\\)$"),
      `NODE_OPTIONS must carry the escaped, anchored pattern into the suite's node invocation — got: ${JSON.stringify(nodeOptions)}`,
    );
    const log = readFileSync(join(out, "tests.log"), "utf8");
    assert.match(log, /^ok 1 - probe pin tracks the live copy$/m, "the sibling probe test still ran");
    assert.doesNotMatch(log, /\(freshness\)/, "the freshness-tagged probe test was excluded by the pattern, not run and not failed");
    assert.match(log, /^# tests 1$/m, "the TAP summary counts only the sibling — node's name filter omits the excluded pin from the stream entirely");
    assert.match(log, /^# fail 0$/m);
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});
