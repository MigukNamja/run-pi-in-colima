import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, relative } from "node:path";
import { tmpdir } from "node:os";
import { gateProgressLine, suiteReuseLine } from "../../src/afksync/afksync-suiterun.mjs";
import { deepProgressLine, deepMarkerLine, deepReuseLine } from "../../src/afkdeepgate.mjs";
import { coveragePassLines } from "../../src/afksync/afksync-coveragegate.mjs";
import { freeIdsPassLines } from "../../src/afksync/afksync-freeids.mjs";
import { captureTopUpLines } from "../../src/afksync/afksync-wholetree.mjs";
import { networkRetryLines } from "../../src/afksync/afksync-deepgate.mjs";
import { printRefusal } from "../../src/afksync/afksync-refusal.mjs";
import { baselineLine } from "../../src/afkq/afkq-baselinerecord.mjs";
import { probeLine } from "../../src/afkq/afkq-probeartifact.mjs";
import { candidateLine } from "../../src/afkq/afkq-candidateselect.mjs";
import { landingsLines } from "../../src/scopenotice.mjs";
import { rejectedLines, turnErrorLines } from "../../src/afkq/afkq-guards.mjs";

const ROOT = join(import.meta.dirname, "..", "..", "..");
const COLS = 80;
const gate = { timeoutSecs: 9999, minTickets: 999 };
const pass = { tip: "0123456789abcdef0123456789abcdef01234567", testedAt: "2026-11-17T13:25:48.618Z" };
const branch = "afk/staging";
const hostBranch = "release/very-long-host-branch-name-that-runs-well-past-the-limit";
const path = `/Users/someone/run-pi-in-colima/.sandcastle/logs/coverage-capture/${"0123456789abcdef".repeat(2)}01234567.info`;
const wide = "x".repeat(300);
const sha = "0123456789abcdef0123456789abcdef01234567";

const consolePrefixes = [...readFileSync(join(ROOT, "bin/lib/afklog.awk"), "utf8").matchAll(/index\(\$0, "([^"]+)"\) == 1/g)]
  .map((m) => m[1])
  .filter((p) => !/ISSUE /.test(p));

const verdictOf = { judged: { files: 9999, lines: 99999 }, detail: `4 candidate lines — every added line measured covered by ${path}`, checked: 99999 };

function render() {
  const out = [];
  const errOut = { write: (s) => out.push(s) };
  printRefusal({ branch, hostBranch, repair: wide, mergeErr: wide, reds: Array.from({ length: 12 }, () => wide), out: errOut });
  const failing = { actor: wide, step: wide, install: wide, label: wide };
  return [
    ...out,
    gateProgressLine({ gate, hostBranch, branch, ff: true }),
    gateProgressLine({ gate, ff: false }),
    gateProgressLine({ branch, hostBranch, gate, ff: false, rebase: true }),
    suiteReuseLine({ branch, pass }),
    deepProgressLine({ gate, tickets: 99999 }),
    deepMarkerLine({ gate, tickets: 99999 }),
    deepReuseLine({ branch, pass }),
    coveragePassLines(verdictOf),
    freeIdsPassLines(verdictOf),
    captureTopUpLines({ branch, why: wide, gate }),
    networkRetryLines(wide),
    baselineLine({ sha, verdict: "green", durationSecs: 99999 }),
    baselineLine({ sha, verdict: "red-capability", durationSecs: 99999, failing }),
    baselineLine({ sha, verdict: "red-suite", durationSecs: 99999, failing }),
    baselineLine({ sha, verdict: "unknown", durationSecs: 99999, retried: true, note: wide }),
    probeLine({ sha, verdict: "green-modulo-waivers", durationSecs: 99999, consumed: [{ step: wide }] }),
    probeLine({ sha, verdict: "red", durationSecs: 99999, unwaivered: [{ step: wide }] }),
    probeLine({ sha, verdict: "unknown", durationSecs: 99999, retried: true, note: wide }),
    candidateLine({ sha, container: "unknown", host: "unknown", containerSecs: 99999, hostSecs: 99999, failed: [{ step: wide, bucket: wide }], unverified: true, reused: true }),
    landingsLines(Array.from({ length: 100 }, (_, i) => ({ number: 99900 + i, body: `## Scope\n\n\`\`\`paths\n${path.replace(".info", ".sh")}\n${path}*\n\`\`\`\n` })), true).join("\n"),
    rejectedLines(`${wide}\n${wide}`),
    turnErrorLines(wide),
  ].join("\n");
}

function overWide(text) {
  return text.split("\n").filter((l) => consolePrefixes.some((p) => l.startsWith(p)) && [...l].length > COLS);
}

test("every JS console line fits an 80-column terminal at worst-case interpolations", () => {
  const text = render();
  assert.deepEqual(overWide(text).map((l) => `${[...l].length}: ${l}`), []);
  for (const p of consolePrefixes.filter((x) => !x.includes("RUN END"))) assert.ok(text.includes(p), `no rendered line carries the console prefix ${JSON.stringify(p)}`);
});

test("a console line over 80 columns is caught", () => {
  assert.equal(overWide(`==> The AFK run's sync: ${"y".repeat(80)}`).length, 1);
  assert.equal(overWide(`    ==> The AFK run's ${"y".repeat(80)}`).length, 0);
  assert.equal(overWide(`==> The AFK run ${"—".repeat(64)}`).length, 0);
});

function bashRender(script, env) {
  const r = spawnSync("bash", ["-c", script], { cwd: ROOT, encoding: "utf8", env: { ...process.env, ...env } });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}

const shellVars = { n: "999", count: "999", items_n: "999", k: "999", hostbranch: hostBranch, branch, items: Array.from({ length: 50 }, (_, i) => `#${i + 100} (still open → blocked)`).join(", "), iword: "issues", cword: "commits", state: wide, clist: wide, word: "commits" };

test("every shell console banner headline fits at worst-case interpolations", () => {
  const files = ["bin/lib/afkreport.sh", ...readdirSync(join(ROOT, "bin/lib/afkreportlib")).map((f) => `bin/lib/afkreportlib/${f}`)];
  let seen = 0;
  for (const file of files) {
    for (const m of readFileSync(join(ROOT, file), "utf8").matchAll(/afkreport_banner "((?:✔ ISSUE|■ RUN END)(?:[^"\\]|\\.)*)"/g)) {
      const line = bashRender(`eval "printf '%s' \\"$H\\""`, { ...shellVars, H: m[1].replace(/\$1/g, branch).replace(/\$\{2:-HEAD\}/g, hostBranch) });
      seen += 1;
      assert.ok([...line].length <= COLS, `${file}: ${[...line].length} cols: ${line}`);
    }
  }
  assert.ok(seen >= 9, `only ${seen} console banners found`);
});

test("the recovery guide's console line fits", () => {
  const out = bashRender(`source bin/lib/afksync.sh; afksync_guide_text "${hostBranch}" 0`, {});
  const first = out.split("\n")[0];
  assert.ok(first.startsWith("==> The AFK run"), first);
  assert.ok([...first].length <= COLS, `${[...first].length} cols: ${first}`);
});

function sourcesUnder(dir) {
  return readdirSync(join(ROOT, dir), { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile() && /\.(mjs|sh)$/.test(e.name))
    .map((e) => relative(ROOT, join(e.parentPath, e.name)));
}

const COVERED = new Set([
  "afk-run/src/afkdeepgate.mjs",
  "afk-run/src/afkq/afkq-baselinerecord.mjs",
  "afk-run/src/afkq/afkq-candidateselect.mjs",
  "afk-run/src/afkq/afkq-guards.mjs",
  "afk-run/src/afkq/afkq-probeartifact.mjs",
  "afk-run/src/scopenotice.mjs",
  "afk-run/src/afksync/afksync-base.mjs",
  "afk-run/src/afksync/afksync-coveragegate.mjs",
  "afk-run/src/afksync/afksync-deepgate.mjs",
  "afk-run/src/afksync/afksync-mergedtree.mjs",
  "afk-run/src/afksync/afksync-freeids.mjs",
  "afk-run/src/afksync/afksync-refusal.mjs",
  "afk-run/src/afksync/afksync-suiterun.mjs",
  "afk-run/src/afksync/afksync-wholetree.mjs",
  "bin/lib/afkreport.sh",
  "bin/lib/afksync.sh",
  "bin/lib/afkreportlib/attribution.sh",
  "bin/lib/afkreportlib/staged.sh",
  "bin/lib/afklog.awk",
]);

test("a new console line producer must join this suite's coverage", () => {
  const needles = [...consolePrefixes, "RUN END", "✔ ISSUE"];
  const producers = [...sourcesUnder("afk-run/src"), ...sourcesUnder("bin/lib")]
    .filter((f) => !f.includes("/test/"))
    .filter((f) => needles.some((n) => readFileSync(join(ROOT, f), "utf8").includes(n)));
  const uncovered = producers.filter((f) => !COVERED.has(f));
  assert.deepEqual(uncovered, [], "render the new producer at worst-case inputs above, then list it in COVERED");
});

test("the ISSUE banners fit when the title map clips titles to the launcher's bound", () => {
  const clip = /if length > (\d+) then/.exec(readFileSync(join(ROOT, "bin/afk.sh"), "utf8"));
  assert.ok(clip, "bin/afk.sh no longer clips the titles it writes for the banners");
  const dir = mkdtempSync(join(tmpdir(), "linewidth-"));
  const map = join(dir, "titles.tsv");
  writeFileSync(map, `99999\t${"t".repeat(Number(clip[1]))}\n`);
  const script = `printf 'AFK▶ #99999 x\\nAFK✔ #99999 x\\nAFK⏸ #99999 x\\nAFK✘ #99999 x\\n' | awk -v titlemap="${map}" -f bin/lib/afklog.awk`;
  const out = bashRender(script, {});
  rmSync(dir, { recursive: true, force: true });
  const banners = out.split("\n").filter((l) => / ISSUE #/.test(l));
  assert.equal(banners.length, 4, out);
  assert.deepEqual(banners.filter((l) => [...l].length > COLS), []);
});
