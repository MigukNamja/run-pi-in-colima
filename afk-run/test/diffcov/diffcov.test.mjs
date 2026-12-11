import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const SRC = join(ROOT, "afk-run", "src");
const V8TOLCOV = join(ROOT, "harness", "lib", "v8tolcov.mjs");

const { scoreDiffCoverage, addedLinesByFile, isCandidateLine, parseLcovDA, twinMapFromTreeish } = await import(
  join(SRC, "diffcov.mjs")
);

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "diffcov-"));
  const git = (args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" });
  git(["init", "-q", "-b", "main"]);
  git(["config", "user.email", "t@example.invalid"]);
  git(["config", "user.name", "t"]);
  writeFileSync(join(dir, ".gitignore"), "v8out/\ncovout/\ncapture.info\nverdict.json\n.sandcastle/logs/\n");
  writeFileSync(join(dir, "base.txt"), "base\n");
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "base"]);
  return { dir, git, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function commitBranch(h, rel, text) {
  h.git(["checkout", "-q", "-B", "afk/staging"]);
  const abs = join(h.dir, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, text);
  h.git(["add", "-A"]);
  h.git(["commit", "-q", "-m", "landing"]);
  return h.git(["rev-parse", "afk/staging^{tree}"]).trim();
}

function lcov(records) {
  return records
    .map(([sf, das]) =>
      ["TN:js", `SF:${sf}`, ...das.map(([l, c]) => `DA:${l},${c}`), `LF:${das.length}`, `LH:${das.filter(([, c]) => c > 0).length}`, "end_of_record"].join("\n"),
    )
    .join("\n");
}

test("#654 the diff's added lines are the judged set: addedLinesByFile resolves hunk numbering over a whole-file add", () => {
  const h = fixture();
  try {
    h.git(["checkout", "-q", "-B", "afk/staging"]);
    writeFileSync(join(h.dir, "mod.mjs"), "one\ntwo\nthree\nfour\nfive\n");
    h.git(["add", "-A"]);
    h.git(["commit", "-q", "-m", "landing"]);
    const tree = h.git(["rev-parse", "afk/staging^{tree}"]).trim();
    const added = addedLinesByFile({ root: h.dir, base: "main", head: tree });
    assert.deepEqual([...added.keys()], ["mod.mjs"]);
    assert.deepEqual([...added.get("mod.mjs")], [1, 2, 3, 4, 5], "a whole-file add numbers every line from 1");
  } finally {
    h.cleanup();
  }
});

test("#654 a candidate line is an added line that is neither blank nor brace-only (the rule's carve-outs, verbatim)", () => {
  assert.equal(isCandidateLine("export function f(n) { return n; }"), true);
  assert.equal(isCandidateLine("  return n + 1;"), true);
  assert.equal(isCandidateLine("} else {"), true, "a compound line has words — judged");
  assert.equal(isCandidateLine(""), false, "blank");
  assert.equal(isCandidateLine("   "), false, "whitespace-only");
  assert.equal(isCandidateLine("{"), false);
  assert.equal(isCandidateLine("}"), false);
  assert.equal(isCandidateLine("}}"), false);
  assert.equal(isCandidateLine("{ }"), false, "braces and whitespace only");
});

test("#654 a planted uncovered changed line refuses, naming path:line against a REAL V8 capture produced by harness/lib/v8tolcov.mjs", () => {
  const h = fixture();
  try {
    const v8dir = join(h.dir, "v8out");
    const covdir = join(h.dir, "covout");
    const innerEnv = { ...process.env, NODE_V8_COVERAGE: v8dir };
    delete innerEnv.NODE_TEST_CONTEXT;
    writeFileSync(join(h.dir, "mod.mjs"), "export function covered(n) {\n  return n + 1;\n}\n");
    writeFileSync(
      join(h.dir, "mod.test.mjs"),
      "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { covered } from './mod.mjs';\ntest('covered', () => { assert.equal(covered(1), 2); });\n",
    );
    h.git(["add", "-A"]);
    h.git(["commit", "-q", "-m", "measured"]);
    const r = spawnSync(process.execPath, ["--test", "mod.test.mjs"], {
      cwd: h.dir,
      encoding: "utf8",
      env: innerEnv,
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.ok(existsSync(v8dir), "the V8 dump exists after the run");
    mkdirSync(covdir, { recursive: true });
    const conv = spawnSync(process.execPath, [V8TOLCOV, "--v8", v8dir, "--out", covdir, "--root", h.dir], { encoding: "utf8" });
    assert.equal(conv.status, 0, conv.stderr);
    const lcovPath = join(covdir, "js-lcov.info");
    assert.ok(existsSync(lcovPath), "the converter wrote the capture");
    const tree = commitBranch(h, "mod.mjs", "export function covered(n) {\n  return n + 1;\n}\n\nexport function uncovered(n) {\n  return n + 2;\n}\n");
    h.git(["checkout", "-q", "main"]);
    const v = scoreDiffCoverage({ root: h.dir, base: "main", head: tree, lcovPath });
    assert.equal(v.verdict, "refuse");
    assert.equal(v.kind, "coverage");
    assert.deepEqual(v.lines, ["mod.mjs:5", "mod.mjs:6"], "the landing's never-executed lines are named as path:line (line texts read from the judged tree, not the worktree)");
    assert.match(v.repair, /#640/);
    assert.match(v.repair, /never executed under the suite's capture/);
    assert.match(v.repair, /committed to afk\/staging/);
  } finally {
    h.cleanup();
  }
});

test("#654 the same capture with every measured candidate covered passes, and blank/brace-only added lines are never judged (DA 0 on a `}` line is fine)", () => {
  const h = fixture();
  try {
    const tree = commitBranch(h, "mod2.mjs", ["export function twice(n) {", "  return n * 2;", "}", "", "{"].join("\n"));
    h.git(["checkout", "-q", "main"]);
    const lcovPath = join(h.dir, "capture.info");
    writeFileSync(lcovPath, lcov([["mod2.mjs", [[1, 1], [2, 1], [3, 0], [5, 0]]]]));
    const v = scoreDiffCoverage({ root: h.dir, base: "main", head: tree, lcovPath });
    assert.equal(v.verdict, "pass", JSON.stringify(v));
    assert.deepEqual(v.judged, { files: 1, lines: 2 }, "only lines 1 and 2 are candidates — '}', blank and '{' carve out");
    assert.equal(v.skipped.nonCandidates, 3);
    assert.match(v.detail, /every added line measured covered/);
  } finally {
    h.cleanup();
  }
});

test("#654 a missing or unreadable capture refuses unmeasured, never passes — by function and through the CLI (exit 1, JSON verdict)", () => {
  const h = fixture();
  try {
    const tree = commitBranch(h, "mod3.mjs", "export const a = 1;\n");
    h.git(["checkout", "-q", "main"]);
    const v = scoreDiffCoverage({ root: h.dir, base: "main", head: tree, lcovPath: join(h.dir, "nope", "js-lcov.info") });
    assert.equal(v.verdict, "refuse");
    assert.equal(v.kind, "unmeasured");
    assert.equal(v.missingCapture, true);
    assert.match(v.repair, /measured-only/);
    assert.match(v.repair, /never passes/);
    const cli = spawnSync(
      process.execPath,
      [join(SRC, "diffcov.mjs"), "--root", h.dir, "--base", "main", "--head", tree, "--lcov", "nope/js-lcov.info", "--json", join(h.dir, "verdict.json")],
      { encoding: "utf8" },
    );
    assert.equal(cli.status, 1, "the CLI exits 1 on a refusal");
    const verdict = JSON.parse(readFileSync(join(h.dir, "verdict.json"), "utf8"));
    assert.equal(verdict.verdict, "refuse");
    assert.equal(verdict.kind, "unmeasured");
  } finally {
    h.cleanup();
  }
});

test("#654 an empty or DA-less lcov record is no measured basis: the in-scope file refuses unmeasured, naming it", () => {
  const h = fixture();
  try {
    const tree = commitBranch(h, "mod4.mjs", "export const b = 2;\n");
    h.git(["checkout", "-q", "main"]);
    const lcovPath = join(h.dir, "capture.info");
    writeFileSync(lcovPath, lcov([["mod4.mjs", []]]));
    const v = scoreDiffCoverage({ root: h.dir, base: "main", head: tree, lcovPath });
    assert.equal(v.verdict, "refuse");
    assert.equal(v.kind, "unmeasured");
    assert.deepEqual(v.unmeasuredFiles, ["mod4.mjs"]);
    assert.deepEqual(v.lines, []);
    assert.match(v.repair, /no measured basis/);
  } finally {
    h.cleanup();
  }
});

test("#654 scope: added test lines and bin/ shell are skipped entirely; hand-written shell outside bin/ refuses untraceable", () => {
  const h = fixture();
  try {
    const lcovPath = join(h.dir, "capture.info");
    writeFileSync(lcovPath, lcov([]));
    const tree1 = commitBranch(h, "scripts/run.sh", "#!/usr/bin/env bash\necho hi\n");
    h.git(["checkout", "-q", "main"]);
    let v = scoreDiffCoverage({ root: h.dir, base: "main", head: tree1, lcovPath });
    assert.equal(v.verdict, "refuse");
    assert.equal(v.kind, "untraceable", "shell outside bin/ has no tracer at the boundary — a human's repair, not a test's (#674)");
    assert.deepEqual(v.shellFiles, ["scripts/run.sh"], "the refusal names the file");
    assert.match(v.repair, /human lands it/);
    assert.match(v.repair, /bashcov\.sh:100/, "the repair states the actual cause: the shell tracer normalizes bin/ alone");
    const tree2 = commitBranch(h, "bin/lib/tool.sh", "#!/usr/bin/env bash\n:\n");
    v = scoreDiffCoverage({ root: h.dir, base: "main", head: tree2, lcovPath });
    assert.equal(v.verdict, "pass", "bin/ is out of scope — nothing to judge");
    assert.equal(v.judged.files, 0);
    const tree3 = commitBranch(h, "test/new.test.mjs", "import test from 'node:test';\ntest('x', () => {});\n");
    v = scoreDiffCoverage({ root: h.dir, base: "main", head: tree3, lcovPath: join(h.dir, "absent.info") });
    assert.equal(v.verdict, "pass", "a test-only diff has no in-scope files — nothing is judged, the missing capture is never consulted");
    const tree4 = commitBranch(h, "test/helpers/thing.sh", "#!/usr/bin/env bash\n:\n");
    v = scoreDiffCoverage({ root: h.dir, base: "main", head: tree4, lcovPath: join(h.dir, "absent.info") });
    assert.equal(v.verdict, "pass", "test/ shell is out of scope on the same segment rule as a test .mjs — a fixture helper is never a human landing");
    assert.equal(v.judged.files, 0);
  } finally {
    h.cleanup();
  }
});

test("#674 the exempt wiring paths are judged by name: .github/scripts/verify-local.sh passes and is named in the verdict, an unlisted script next to it still refuses", () => {
  const h = fixture();
  try {
    const lcovPath = join(h.dir, "capture.info");
    writeFileSync(lcovPath, lcov([]));
    const exempt = commitBranch(h, ".github/scripts/verify-local.sh", "#!/usr/bin/env bash\necho verify\n");
    h.git(["checkout", "-q", "main"]);
    let v = scoreDiffCoverage({ root: h.dir, base: "main", head: exempt, lcovPath });
    assert.equal(v.verdict, "pass", "the mirror's wiring is exempt by name, not refused by prefix");
    assert.deepEqual(v.exemptShell, [".github/scripts/verify-local.sh"], "the exemption is visible in the verdict, never silent");
    assert.match(v.detail, /is exempt wiring/);
    const unlisted = commitBranch(h, ".github/scripts/sneak.sh", "#!/usr/bin/env bash\n:\n");
    v = scoreDiffCoverage({ root: h.dir, base: "main", head: unlisted, lcovPath });
    assert.equal(v.kind, "untraceable", "a new script in the same directory is not exempt — the list is enumerated, not a prefix");
  } finally {
    h.cleanup();
  }
});

test("#674 --scope-check answers before the night, with no capture at all: exit 0 for an exempt/`.mjs` diff, exit 1 naming the untraceable file", () => {
  const h = fixture();
  try {
    const cli = join(SRC, "diffcov.mjs");
    const run = (head) => spawnSync(process.execPath, [cli, "--scope-check", "--root", h.dir, "--base", "main", "--head", head], { encoding: "utf8", env: { ...process.env, AFK_HUMAN_ONLY: "1" } });
    const clean = commitBranch(h, "mod.mjs", "export const x = 1;\n");
    h.git(["checkout", "-q", "main"]);
    let r = run(clean);
    assert.equal(r.status, 0, "a .mjs-only diff passes the scope check without a capture: " + r.stderr);
    assert.match(r.stderr, /scope check only/);
    const wiring = commitBranch(h, ".github/scripts/verify-local.sh", "#!/usr/bin/env bash\n:\n");
    r = run(wiring);
    assert.equal(r.status, 0, "the exempt wiring path is not an untraceable refusal: " + r.stderr);
    const bad = commitBranch(h, "scripts/run.sh", "#!/usr/bin/env bash\n:\n");
    r = run(bad);
    assert.equal(r.status, 1, "the scope check refuses the untraceable file before any night is spent");
    assert.match(r.stderr, /refuse \(untraceable\)/);
    assert.match(r.stderr, /scripts\/run\.sh/);
  } finally {
    h.cleanup();
  }
});

test("#654 a .sandcastle/ twin's added lines are judged at its source twin — the refusal names the source path:line", () => {
  const h = fixture();
  try {
    h.git(["checkout", "-q", "-B", "afk/staging"]);
    mkdirSync(join(h.dir, "herdr", "src"), { recursive: true });
    writeFileSync(join(h.dir, "herdr", "src", "foo.mjs"), "export const one = 1;\nexport const two = 2;\n");
    mkdirSync(join(h.dir, ".sandcastle"), { recursive: true });
    writeFileSync(join(h.dir, ".sandcastle", "foo.mjs"), "export const one = 1;\nexport const two = 2;\n");
    h.git(["add", "-A"]);
    h.git(["commit", "-q", "-m", "landing"]);
    const tree = h.git(["rev-parse", "afk/staging^{tree}"]).trim();
    const twins = twinMapFromTreeish(h.dir, tree);
    assert.deepEqual([...twins.keys()], [".sandcastle/foo.mjs"], "the twin map comes from the judged tree");
    assert.equal(twins.get(".sandcastle/foo.mjs"), "herdr/src/foo.mjs", "unique basename maps to its source twin");
    h.git(["checkout", "-q", "main"]);
    const lcovPath = join(h.dir, "capture.info");
    writeFileSync(lcovPath, lcov([["herdr/src/foo.mjs", [[1, 1], [2, 1]]]]));
    let v = scoreDiffCoverage({ root: h.dir, base: "main", head: tree, lcovPath });
    assert.equal(v.verdict, "pass", JSON.stringify(v));
    assert.equal(v.skipped.twinsRemapped, 2, "both added lines are remapped to the source twin and judged there");
    assert.deepEqual(v.judged, { files: 1, lines: 2 }, "the judged file is the source twin, not the twin path");
    writeFileSync(lcovPath, lcov([["herdr/src/foo.mjs", [[1, 1], [2, 0]]]]));
    v = scoreDiffCoverage({ root: h.dir, base: "main", head: tree, lcovPath });
    assert.equal(v.verdict, "refuse");
    assert.equal(v.kind, "coverage");
    assert.deepEqual(v.lines, ["herdr/src/foo.mjs:2"], "the twin's added line is judged — and named — at the source twin");
  } finally {
    h.cleanup();
  }
});

test("#654 the CLI refuses to run without its required flags: usage on stderr, exit 2", () => {
  const cli = spawnSync(process.execPath, [join(SRC, "diffcov.mjs")], { encoding: "utf8" });
  assert.equal(cli.status, 2);
  assert.match(cli.stderr, /^usage: node diffcov\.mjs --root <repo>/);
});

test("#654 an --json path that cannot be written is a could-not-run exit, never a swallow", () => {
  const h = fixture();
  try {
    const tree = commitBranch(h, "mod9.mjs", "export const a = 1;\n");
    h.git(["checkout", "-q", "main"]);
    writeFileSync(join(h.dir, "blocker"), "a file where a directory is needed\n");
    const cli = spawnSync(
      process.execPath,
      [join(SRC, "diffcov.mjs"), "--root", h.dir, "--base", "main", "--head", tree, "--lcov", "nope.info", "--json", join(h.dir, "blocker", "verdict.json")],
      { encoding: "utf8" },
    );
    assert.equal(cli.status, 2, cli.stderr);
    assert.match(cli.stderr, /cannot write --json/);
  } finally {
    h.cleanup();
  }
});

test("#654 a deleted .mjs mints no candidate lines: the deletion's hunk carries no +++ path", () => {
  const h = fixture();
  try {
    h.git(["checkout", "-q", "main"]);
    writeFileSync(join(h.dir, "gone.mjs"), "export const a = 1;\nexport const b = 2;\n");
    h.git(["add", "gone.mjs"]);
    h.git(["commit", "-q", "-m", "tracked"]);
    h.git(["checkout", "-q", "-B", "afk/staging"]);
    h.git(["rm", "-q", "gone.mjs"]);
    h.git(["commit", "-q", "-m", "delete it"]);
    const tree = h.git(["rev-parse", "afk/staging^{tree}"]).trim();
    const added = addedLinesByFile({ root: h.dir, base: "main", head: tree });
    assert.equal(added.size, 0, "a deletion's @@ header has no +++ path — no candidate lines are minted");
  } finally {
    h.cleanup();
  }
});

test("#654 worktree mode (head null) reads line text from the worktree; an unreadable worktree file keeps its lines candidates", () => {
  const h = fixture();
  try {
    h.git(["checkout", "-q", "-B", "afk/staging"]);
    mkdirSync(join(h.dir, "herdr", "src"), { recursive: true });
    writeFileSync(join(h.dir, "herdr", "src", "src9.mjs"), "export const one = 1;\n");
    mkdirSync(join(h.dir, ".sandcastle"), { recursive: true });
    writeFileSync(join(h.dir, ".sandcastle", "src9.mjs"), "export const one = 1;\n");
    h.git(["add", "-A"]);
    h.git(["commit", "-q", "-m", "tracked"]);
    const base = h.git(["rev-parse", "HEAD"]).trim();
    writeFileSync(join(h.dir, ".sandcastle", "src9.mjs"), "export const one = 1;\nexport const two = 2;\n");
    const lcovPath = join(h.dir, "capture.info");
    writeFileSync(lcovPath, lcov([["herdr/src/src9.mjs", [[1, 1], [2, 1]]]]));
    let v = scoreDiffCoverage({ root: h.dir, base, head: null, lcovPath });
    assert.equal(v.verdict, "pass", JSON.stringify(v));
    assert.equal(v.skipped.twinsRemapped, 1, "the twin's worktree line is judged at the source twin");
    writeFileSync(lcovPath, lcov([["herdr/src/src9.mjs", [[1, 1]]]]));
    rmSync(join(h.dir, "herdr", "src", "src9.mjs"));
    v = scoreDiffCoverage({ root: h.dir, base, head: null, lcovPath });
    assert.equal(v.verdict, "refuse");
    assert.deepEqual(v.lines, ["herdr/src/src9.mjs:2"], "the unreadable worktree file's added lines stay candidates and refuse");
  } finally {
    h.cleanup();
  }
});

test("#654 an orphan twin (no unique source basename) is out of scope, never unmeasured", () => {
  const h = fixture();
  try {
    h.git(["checkout", "-q", "-B", "afk/staging"]);
    mkdirSync(join(h.dir, ".sandcastle"), { recursive: true });
    writeFileSync(join(h.dir, ".sandcastle", "orphan.mjs"), "export const a = 1;\n");
    h.git(["add", "-A"]);
    h.git(["commit", "-q", "-m", "landing"]);
    const tree = h.git(["rev-parse", "afk/staging^{tree}"]).trim();
    h.git(["checkout", "-q", "main"]);
    const lcovPath = join(h.dir, "capture.info");
    writeFileSync(lcovPath, lcov([[".sandcastle/orphan.mjs", [[1, 0]]]]));
    const v = scoreDiffCoverage({ root: h.dir, base: "main", head: tree, lcovPath });
    assert.equal(v.verdict, "pass", JSON.stringify(v));
    assert.equal(v.skipped.outOfScope, 1, "the orphan twin's added line is out of the judged set");
    assert.equal(v.unmeasuredFiles.length, 0);
  } finally {
    h.cleanup();
  }
});

test("#654 the capture glob set has one definition: afksync's COVERAGE_CAPTURE_GLOBS is the coverage script's nine node globs, verbatim", async () => {
  const { COVERAGE_CAPTURE_GLOBS } = await import(join(SRC, "afksync.mjs"));
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  const globs = [...pkg.scripts.coverage.matchAll(/"([^"]+\.test\.mjs)"/g)].map((m) => m[1]);
  assert.ok(globs.length >= 9, "the coverage script drives at least the nine service-folder node globs");
  assert.deepEqual(COVERAGE_CAPTURE_GLOBS, globs, "drift between the capture's globs and the coverage script unmeasures a domain — the pin fires");
});

test("#1653 a path under a real b/ directory keeps its name, so a prefix strip never errors a good diff", () => {
  const h = fixture();
  try {
    h.git(["checkout", "-q", "-B", "feat"]);
    mkdirSync(join(h.dir, "b"), { recursive: true });
    writeFileSync(join(h.dir, "b", "foo.mjs"), "export const a = 1;\nexport const b = 2;\nexport const c = 3;\nexport const d = 4;\n");
    h.git(["add", "-A"]);
    h.git(["commit", "-qm", "add"]);
    const tree = h.git(["rev-parse", "HEAD"]).trim();
    const byFile = addedLinesByFile({ root: h.dir, base: "main", head: tree });
    assert.deepEqual([...byFile].map(([path, lines]) => [path, [...lines]]), [["b/foo.mjs", [1, 2, 3, 4]]]);
  } finally {
    h.cleanup();
  }
});

test("#654 the lcov parser keeps the last DA count per line and drops records with none", () => {
  const da = parseLcovDA(lcov([["a.mjs", [[1, 1], [1, 3], [2, 0]]]]));
  assert.equal(da.get("a.mjs").get(1), 3, "the last DA row wins");
  assert.equal(da.get("a.mjs").get(2), 0);
  const empty = parseLcovDA("TN:js\nSF:b.mjs\nLF:0\nLH:0\nend_of_record\n");
  assert.equal(empty.size, 0, "an SF block with no DA rows yields no entry — no measured basis");
});

test("#1653 the lcov SF prefix is stripped once, at the front, so a path that carries the tag itself keeps it", () => {
  const twice = parseLcovDA("SF:SF:deep.mjs\nDA:1,1\n");
  assert.deepEqual([...twice.keys()], ["SF:deep.mjs"], "one leading SF: goes, the path's own stays — a slice or a global replace would eat both");
  assert.equal(twice.get("SF:deep.mjs").get(1), 1, "the record under the kept name is measured");
  const padded = parseLcovDA("   SF:  pad.mjs  \nDA:2,0\n");
  assert.deepEqual([...padded.keys()], ["pad.mjs"], "the padded tag and path still resolve to the bare path");
  const later = parseLcovDA("xSF:late.mjs\nDA:1,1\n");
  assert.equal(later.size, 0, "a tag not at the front is not a record start — the anchored strip leaves it alone");
});

test("#663 a capture whose SF set does not resolve within the judged tree refuses unmeasured with a foreign-basis detail, never scored", () => {
  const h = fixture();
  try {
    const tree = commitBranch(h, "mod5.mjs", "export const c = 3;\n");
    h.git(["checkout", "-q", "main"]);
    const lcovPath = join(h.dir, "capture.info");
    writeFileSync(lcovPath, lcov([["mod5.mjs", [[1, 1]]], ["elsewhere/ghost.mjs", [[1, 1], [2, 1]]]]));
    const v = scoreDiffCoverage({ root: h.dir, base: "main", head: tree, lcovPath });
    assert.equal(v.verdict, "refuse");
    assert.equal(v.kind, "unmeasured");
    assert.deepEqual(v.foreignPaths, ["elsewhere/ghost.mjs"], "the SF path the judged tree does not carry is named");
    assert.deepEqual(v.unmeasuredFiles, []);
    assert.match(v.detail, /foreign capture basis/);
    assert.match(v.repair, /not the judged tree's own/);
    assert.match(v.repair, /throwaway worktree with a scratch key, never at the host-tree root/, "the repair carries the #663 session guidance");
  } finally {
    h.cleanup();
  }
});

test("#663 a capture whose measured span exceeds the judged tree's own file refuses — the record measured different content", () => {
  const h = fixture();
  try {
    const tree = commitBranch(h, "mod6.mjs", "export const d = 4;\n");
    h.git(["checkout", "-q", "main"]);
    const lcovPath = join(h.dir, "capture.info");
    writeFileSync(lcovPath, lcov([["mod6.mjs", [[1, 1], [2, 1], [3, 1]]]]));
    const v = scoreDiffCoverage({ root: h.dir, base: "main", head: tree, lcovPath });
    assert.equal(v.verdict, "refuse");
    assert.equal(v.kind, "unmeasured");
    assert.deepEqual(v.foreignPaths, [], "the path exists in the tree — only the span is foreign");
    assert.deepEqual(v.foreignContent, ["mod6.mjs (measured to line 3, the judged tree's file has 1)"]);
    assert.match(v.detail, /foreign capture basis/);
  } finally {
    h.cleanup();
  }
});

test("#663 a capture whose span fits the judged tree's file still scores — the key-verify never refuses a healthy record", () => {
  const h = fixture();
  try {
    const tree = commitBranch(h, "mod7.mjs", "export const e = 5;\nexport const f = 6;\n");
    h.git(["checkout", "-q", "main"]);
    const lcovPath = join(h.dir, "capture.info");
    writeFileSync(lcovPath, lcov([["mod7.mjs", [[1, 1], [2, 2]]]]));
    const v = scoreDiffCoverage({ root: h.dir, base: "main", head: tree, lcovPath });
    assert.equal(v.verdict, "pass", JSON.stringify(v));
    assert.equal(v.unmeasuredFiles.length, 0);
    assert.equal(v.lines.length, 0);
  } finally {
    h.cleanup();
  }
});
