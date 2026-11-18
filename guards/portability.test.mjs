import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { readAllFiles } from "../harness/lib/readall.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const TREES = [
  "test", "harness",
  "bin",
  ".github/scripts",
  "afk-run/test",
  "herdr/test",
  "tui-run/test",
  "credential-proxy/test",
  "vmguard/test",
  "comment-gate/test",
  "vito/orchestrator/test",
  "vito/back-end/test",
];
const SELF = "guards/portability.test.mjs";

const ls = spawnSync("git", ["ls-files", "--", ...TREES], { cwd: ROOT, encoding: "utf8" });
assert.equal(ls.status, 0, `git ls-files must run (the guard discovers its scan set via the index): ${ls.stderr}`);
const scanned = ls.stdout
  .split("\n")
  .filter(Boolean)
  .filter((f) => !f.endsWith(".md") && f !== SELF);

const DENYLIST = [
  {
    label: "setsid",
    remedy: "choose the process-group launcher at load: setsid when present, else perl -e 'setpgrp(0,0); exec @ARGV' (the #571 shape in harness/lib/afklivestub.mjs)",
    res: [/\bsetsid\s+(?:--?[a-zA-Z][\w-]*\s+)*[A-Za-z0-9_./"'${-]/],
  },
  {
    label: "timeout(1)",
    remedy: "bound with the nd_bounded watchdog (bin/lib/nodedeps.sh) or node's own spawn timeout option — GNU timeout is absent on macOS",
    res: [/(?<![\w-])timeout\s+(?:--?[a-zA-Z][\w=-]*\s+)*(?:\d|\$\{?\w|")/],
  },
  {
    label: "readlink -f",
    remedy: "resolve with cd + pwd -P or node's realpathSync — macOS readlink has no -f",
    res: [/\breadlink\s+(?:-[a-zA-Z]+\s+)*-[a-zA-Z]*f/],
  },
  {
    label: "stat -c",
    remedy: "pair the GNU form with the BSD form (stat -c ... || stat -f ...) — a bare GNU stat -c dies on macOS",
    res: [/\bstat\s+(?:-[a-zA-Z]+\s+)*-[a-zA-Z]*c/],
    portableWhen: (line) => /\bstat\s+-[a-zA-Z]*f/.test(line),
  },
  {
    label: "date -d",
    remedy: "BSD date parses with -j -f; prefer epoch arithmetic or node",
    res: [/\bdate\s+(?:-[a-zA-Z]+\s+)*-[a-zA-Z]*d/],
  },
  {
    label: "sed -i without an attached backup suffix",
    remedy: "use the attached-suffix form (-i.bak) or rewrite with node/awk — GNU -i and BSD -i '' are mutually incompatible",
    res: [/\bsed\s+(?:-[a-zA-Z]+\s+)*-i(?![.\w])/],
  },
  {
    label: "grep -P",
    remedy: "PCRE grep is GNU-only; use node, awk POSIX ERE, or perl",
    res: [/\bgrep\s+(?:-[a-zA-Z]+\s+)*-[a-zA-Z]*P/],
  },
  {
    label: "xargs -r",
    remedy: "--no-run-if-empty is GNU; BSD xargs already skips the empty case — drop -r",
    res: [/\bxargs\s+(?:-\S+\s+)*-r(?![\w-])/],
  },
  {
    label: "mktemp --suffix",
    remedy: "GNU-only; embed the suffix in the template instead (mktemp \"${dir}/x.XXXXXX.log\")",
    res: [/\bmktemp\b[^|;&]*--suffix/],
  },
  {
    label: "mapfile",
    remedy: "bash 4 — the host bash is 3.2 (bin/lib/tpl/test/bash32compat.test.mjs); read with a while-read loop or node",
    res: [/(?:^[ \t]*|[;&|(][ \t]*|\b(?:then|do|else)\s+)mapfile[ \t]+(?!=)/],
  },
  {
    label: "ps axo",
    remedy: "argv assertions over another process's ps line are unreliable cross-platform (macOS truncation and field differences); assert on artifacts the child writes, or pin an allowance",
    res: [/["']ps["'],\s*\[\s*["']axo/, /(?<![\w-])ps\s+(?:-\S+\s+)*axo\b/],
  },
];

const ALLOWANCES = [
  {
    file: "bin/lib/tpl/hold.sh.tpl",
    match: "timeout 6 ts-trial teardown",
    why: "container-side image build: the Dockerfile RUN executes inside the Linux image, where GNU timeout exists by construction — never on the macOS host",
  },
  {
    file: "bin/lib/tpl/entrypoint.sh.tpl",
    match: "if timeout 15 tailscale",
    why: "container-side entrypoint: executes inside the Linux image (GNU coreutils baked), never on the macOS host",
  },
  {
    file: "test/fixtures/templates/Dockerfile.golden",
    match: "timeout 6 ts-trial teardown",
    why: "byte-pin of the rendered Dockerfile template (regeneration parity) — mirrors the container-side tpl allowance",
  },
  {
    file: "test/fixtures/templates/entrypoint.sh.golden",
    match: "if timeout 15 tailscale",
    why: "byte-pin of the rendered entrypoint template — mirrors the container-side tpl allowance",
  },
  {
    file: "bin/lib/tpl/test/holdscript.test.mjs",
    match: "/timeout 6 ts-trial teardown",
    why: "the assertion PINS the container-side tpl's bounded teardown — it matches template text, it invokes nothing",
  },
  {
    file: "bin/lib/interactivebuild.sh",
    match: "owner=$(stat -c %U /home/agent/.pi/agent/extensions",
    why: "container-side smoke (docker run sh -c): runs inside the Linux image, GNU stat guaranteed",
  },
  {
    file: "harness/fixtures/compatroundtrip/scaffold/bin/init-repo.sh",
    match: "owner=$(stat -c %U /home/agent/.pi/agent/extensions",
    why: "artifact pin (#316) — frozen fixture copy of the container-side smoke; the pin is never edited",
  },
  {
    file: "harness/fixtures/compatroundtrip/scaffold/bin/lib/statsize.sh",
    match: 's="$(stat -c %s "$1" 2>/dev/null)" && { printf',
    why: "artifact pin (#316) — frozen fixture copy carrying the two-line GNU-then-BSD fallback; the pin is never edited",
  },
  {
    file: "harness/fixtures/compatroundtrip/scaffold/bin/lib/statsize.sh",
    match: "GNU-first (`stat -c %s`)",
    why: "artifact pin (#316) — frozen fixture prose describing the fallback order; a comment, not an invocation",
  },
  {
    file: "bin/lib/statsize.sh",
    match: 's="$(stat -c %s "$1" 2>/dev/null)" && { printf',
    why: "GNU-first arm whose BSD fallback (stat -f %z) sits on the following line — separate substitutions keep a failed first attempt's partial stdout out of the size, the pollution case bin/lib/test/statsize.test.mjs pins",
  },
  {
    file: "bin/lib/test/statsize.test.mjs",
    match: 'code.indexOf("stat -c %s")',
    why: "assertion pinning the helper's GNU-first order by string search — a source pin, not an invocation",
  },
  {
    file: "bin/lib/test/statsize.test.mjs",
    match: '"helper must use GNU syntax (stat -c %s)"',
    why: "the pin's failure message — prose naming the GNU form, not an invocation",
  },
  {
    file: "harness/lib/afkliveassert.mjs",
    match: 'spawnSync("ps", ["axo", "args"]',
    why: "orphan-tail guard: macOS ps supports axo args and the filter substring-matches only, so truncation degrades gracefully; a ps failure is a vacuous pass, recorded in test/HOST_DEPENDENCE.md — best-effort by design",
  },
  {
    file: "bin/lib/test/afkrunlog.test.mjs",
    match: 'spawnSync("ps", ["axo", "args"]',
    why: "orphan-follower guard: same trade as harness/lib/afkliveassert.mjs — macOS ps supports axo args, the filter substring-matches only, and a ps failure degrades to a vacuous pass (test/HOST_DEPENDENCE.md)",
  },
  {
    file: "harness/lib/afkrunlogfixture.mjs",
    match: 'spawnSync("ps", ["axo", "args"]',
    why: "orphan-follower guard: same trade as harness/lib/afkliveassert.mjs — macOS ps supports axo args, the filter substring-matches only, and a ps failure degrades to a vacuous pass (test/HOST_DEPENDENCE.md)",
  },
  {
    file: "afk-run/test/humanonlywitness.mjs",
    match: 'stat -c "%u:%g %n" ${root}',
    why: "container-side identity probe: the sh -c string runs through sandbox.exec inside the sandcastle container (AFK_ACCEPTANCE_IMAGE), where GNU stat exists by construction — never on the macOS host",
  },
];

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const allowances = ALLOWANCES.map((a) => ({ ...a, re: new RegExp(escapeRe(a.match)) }));

const scanLine = (rule, line) =>
  !(rule.portableWhen && rule.portableWhen(line)) && rule.res.some((re) => re.test(line));

const scanSource = (rel, text) => {
  const out = [];
  text.split("\n").forEach((line, i) => {
    for (const rule of DENYLIST) {
      if (scanLine(rule, line) && !allowances.some((a) => a.file === rel && a.re.test(line))) {
        out.push(`${rel}:${i + 1}: ${rule.label}`);
      }
    }
  });
  return out;
};

const sources = readAllFiles(ROOT, scanned);
const linesByFile = new Map();
const findings = [];
for (const rel of scanned) {
  const buf = sources.get(rel);
  if (!buf || buf.includes(0)) continue;
  const text = buf.toString("utf8");
  linesByFile.set(rel, text.split("\n"));
  findings.push(...scanSource(rel, text));
}

test("the tracked scan trees never invoke host-specific binaries (#575)", () => {
  assert.deepEqual(
    findings,
    [],
    `host-specific invocations found. The divergence surfaces only on the platform lacking the binary — for this repo a macOS handoff hours later (#571 cost 27 red tests and four handoffs). Replace with the portable form, or pin a reasoned allowance entry in guards/portability.test.mjs (content-pinned, staleness-checked — never a bypass). Scan set (${scanned.length} tracked files): ${TREES.join(", ")}. Prose (.md) never executes and is not judged; the guard's own source is likewise out — it carries the denylisted spellings as data (labels, remedies, the canonical corpus) and is judged by the non-vacuity test instead:\n${findings.join("\n")}`,
  );
});

test("every tree in the guard's scan set contributes tracked files — a removed or renamed tree is visible, never silent", () => {
  const byTree = TREES.map((t) => [t, scanned.filter((f) => f === t || f.startsWith(`${t}/`)).length]);
  const empty = byTree.filter(([, n]) => n === 0).map(([t]) => t);
  assert.deepEqual(
    empty,
    [],
    `scan set shrank — no tracked files under: ${empty.join(", ")}. A tree in TREES was removed or renamed; re-point the guard at the live tree (never drop a tree silently — #684). Scanned ${scanned.length} files: ${byTree.map(([t, n]) => `${t}=${n}`).join(", ")}`,
  );
});

test("every portability allowance still pins a live line — a moved or reworded pin re-flags and forces a conscious re-pin", () => {
  const stale = allowances
    .filter((a) => !(linesByFile.get(a.file) ?? []).some((l) => a.re.test(l)))
    .map((a) => `${a.file} :: ${a.match}`);
  assert.deepEqual(
    stale,
    [],
    `stale allowance entries — the pinned line is gone from the live tree, so re-pin or delete:\n${stale.join("\n")}`,
  );
});

test("the guard is not vacuous — every denylist row fires on its canonical violation, and the portable forms pass", () => {
  const canonical = new Map([
    [
      "setsid",
      ['return `setsid bash -c ${shq(script)} </dev/null & lpid=$!; rc=0; wait $lpid || rc=$?; kill -- -$lpid 2>/dev/null || true; exit $rc`;'],
    ],
    ["timeout(1)", ['if timeout 15 tailscale --socket "$TS_DIR/tailscaled.sock" up; then']],
    ["readlink -f", ['HERE="$(readlink -f "$0")"']],
    ["stat -c", ["owner=$(stat -c %U /home/agent/.pi/agent/extensions 2>/dev/null)"]],
    ["date -d", ["day=$(date -d yesterday +%F)"]],
    ["sed -i without an attached backup suffix", ['sed -i \'s/a/b/\' "$ENVF"']],
    ["grep -P", ["grep -P '\\d+' file"]],
    ["xargs -r", ["find . -name x | xargs -r rm"]],
    ["mktemp --suffix", ['mktemp --suffix=.log "${TMPDIR:-/tmp}/afk.XXXXXX"']],
    ["mapfile", ["mapfile -t lines < list"]],
    ["ps axo", ['spawnSync("ps", ["axo", "args"], { encoding: "utf8" })', "ps axo args | grep tail"]],
  ]);
  for (const rule of DENYLIST) {
    const lines = canonical.get(rule.label) ?? [];
    assert.ok(lines.length > 0, `denylist row "${rule.label}" has no canonical violation — the guard cannot prove it fires`);
    for (const line of lines) {
      assert.ok(scanLine(rule, line), `row "${rule.label}" must fire on: ${line}`);
    }
  }
  const portable = [
    'sed -i.bak -E \'/^[A-Za-z_][A-Za-z0-9_]*_API_KEY=/d\' "$ENVF" && rm -f "$ENVF.bak"',
    'mode="$(stat -c \'%a\' "$1" 2>/dev/null || stat -f \'%Lp\' "$1" 2>/dev/null)"',
    'stat -f%Lp "$1" 2>/dev/null || stat -c %a "$1" 2>/dev/null || echo unknown',
    'spawnSync("bash", ["-c", script], { timeout: 20000 })',
    'tailpid="$(pgrep -P $$ -x tail || true)"',
    "command -v setsid >/dev/null 2>&1",
    'DEFAULT_GROUP_LAUNCH = HAS_SETSID ? "setsid" : PERL_SETPGRP',
    "curl -fsS --connect-timeout 3 --max-time 5 https://example.com",
    "nd_bounded 50 docker info --format '{{.Architecture}}'",
    'const mapfile = join(mkdtempSync(tmp), "titles.tsv")',
    "    mapfile = join(mkdtempSync(tmp), \"titles.tsv\")",
    'let timeout = setTimeout(() => finish(false), timeoutMs)',
  ];
  for (const line of portable) {
    const hits = DENYLIST.filter((rule) => scanLine(rule, line)).map((r) => r.label);
    assert.deepEqual(hits, [], `portable form must not trip the guard: ${line}`);
  }
});
