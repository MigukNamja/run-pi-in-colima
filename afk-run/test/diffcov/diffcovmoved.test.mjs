import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const SRC = join(ROOT, "afk-run", "src");
const { scoreDiffCoverage, addedLinesByFile } = await import(join(SRC, "diffcov.mjs"));
const { exemptMoved, makeSource } = await import(join(SRC, "diffcovmoved.mjs"));
const { removedLinesByFile } = await import(join(SRC, "diffcovremoved.mjs"));
const { trailerProblem } = await import(join(SRC, "diffcovtrailers.mjs"));

const helper = ["export function retryWithBackoff(attempt) {", "  const delay = attempt * 250;", "  if (delay > 5000) return null;", "  return delay;", "}"];
const base = ["const a = 1;", ...helper, "const z = 2;"].join("\n");
const rm = (from, to) => new Set(Array.from({ length: to - from + 1 }, (_, i) => from + i));
const add = (...texts) => texts.map((t, i) => ({ line: i + 1, text: t }));
const count = (m) => [...m.values()].reduce((a, s) => a + s.size, 0);

test("#875 a true move is exempt", () => {
  const src = makeSource(base, rm(2, 6));
  assert.equal(count(exemptMoved({ addedByFile: new Map([["d.mjs", add(...helper)]]), sources: [src] })), 5);
});

test("#875 a copy that removes nothing is scored", () => {
  const src = makeSource(base, new Set());
  assert.equal(count(exemptMoved({ addedByFile: new Map([["d.mjs", add(...helper)]]), sources: [src] })), 0);
});

test("#875 a boilerplate run under the alphanumeric floor is scored", () => {
  const src = makeSource(["x", "}", "} catch {", "return null;", "}"].join("\n"), rm(1, 5));
  assert.equal(count(exemptMoved({ addedByFile: new Map([["d.mjs", add("}", "} catch {", "return null;", "}")]]), sources: [src] })), 0);
});

test("#875 a moved-then-edited line is scored", () => {
  const edited = [...helper];
  edited[2] = "  if (delay > 9999) return null;";
  const ex = exemptMoved({ addedByFile: new Map([["d.mjs", add(...edited)]]), sources: [makeSource(base, rm(2, 6))] });
  assert.equal(ex.get("d.mjs")?.has(3) ?? false, false);
});

test("#875 a source that never held the lines exempts nothing", () => {
  const wrong = makeSource("other();\nstuff();\nmore();\nthings();\nhere();", rm(1, 5));
  assert.equal(count(exemptMoved({ addedByFile: new Map([["d.mjs", add(...helper)]]), sources: [wrong] })), 0);
});

test("#875 a helper duplicated across destinations is credited once", () => {
  const ex = exemptMoved({ addedByFile: new Map([["a.mjs", add(...helper)], ["b.mjs", add(...helper)]]), sources: [makeSource(base, rm(2, 6))] });
  assert.equal(count(ex), 5);
});

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "diffcov-moved-"));
  const git = (args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" });
  git(["init", "-q", "-b", "main"]);
  git(["config", "user.email", "t@example.invalid"]);
  git(["config", "user.name", "t"]);
  const write = (rel, text) => {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  };
  write("src/big.mjs", ["export const first = 1;", ...helper, "export const last = 2;", ""].join("\n"));
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "base"]);
  const baseSha = git(["rev-parse", "HEAD"]).trim();
  const lcov = (path, n) => {
    write("cap.info", `TN:js\nSF:${path}\n${Array.from({ length: n }, (_, i) => `DA:${i + 1},0`).join("\n")}\nend_of_record\n`);
    return join(dir, "cap.info");
  };
  return { dir, git, write, baseSha, lcov, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function split(h, message) {
  h.git(["checkout", "-q", "-B", "afk/staging"]);
  h.write("src/big.mjs", "export const first = 1;\nexport const last = 2;\n");
  h.write("src/moved.mjs", [...helper, ""].join("\n"));
  h.git(["add", "-A"]);
  h.git(["commit", "-q", "-m", message]);
  return h.git(["rev-parse", "HEAD^{tree}"]).trim();
}

function score(h, tree, extra = {}) {
  return scoreDiffCoverage({ root: h.dir, base: h.baseSha, head: tree, lcovPath: h.lcov("src/moved.mjs", 5), strand: "afk/staging", ...extra });
}

test("#875 a move-only split with a Moved-from trailer passes on its inherited uncovered lines", () => {
  const h = fixture();
  try {
    const tree = split(h, "#1: split big\n\nMoved-from: src/big.mjs");
    const v = score(h, tree);
    assert.equal(v.verdict, "pass", v.detail);
    assert.equal(v.skipped.movedLines, 4);
  } finally {
    h.cleanup();
  }
});

test("#875 the same split without a trailer refuses as coverage and names the forgotten trailer and its source", () => {
  const h = fixture();
  try {
    const v = score(h, split(h, "#1: split big"));
    assert.equal(v.verdict, "refuse");
    assert.equal(v.kind, "coverage");
    assert.deepEqual(v.movedHint, { matching: 4, uncovered: 4, sources: ["src/big.mjs"] });
    assert.match(v.repair, /4 of the 4 uncovered lines match code this landing removed from src\/big\.mjs.*Moved-from: <path>/);
  } finally {
    h.cleanup();
  }
});

test("#875 a trailer naming a file that lost none of the lines passes nothing", () => {
  const h = fixture();
  try {
    h.write("src/other.mjs", "export const unrelated = 1;\n");
    h.git(["add", "-A"]);
    h.git(["commit", "-q", "-m", "other"]);
    h.baseSha = h.git(["rev-parse", "HEAD"]).trim();
    const v = score(h, split(h, "#1: split big\n\nMoved-from: src/other.mjs"));
    assert.equal(v.verdict, "refuse");
    assert.equal(v.lines.length, 4);
  } finally {
    h.cleanup();
  }
});

test("#875 a moved-then-edited landing scores the edited line even with the trailer", () => {
  const h = fixture();
  try {
    h.git(["checkout", "-q", "-B", "afk/staging"]);
    h.write("src/big.mjs", "export const first = 1;\nexport const last = 2;\n");
    const edited = [...helper];
    edited[2] = "  if (delay > 9999) return null;";
    h.write("src/moved.mjs", [...edited, ""].join("\n"));
    h.git(["add", "-A"]);
    h.git(["commit", "-q", "-m", "#1: edit\n\nMoved-from: src/big.mjs"]);
    const v = score(h, h.git(["rev-parse", "HEAD^{tree}"]).trim());
    assert.equal(v.verdict, "refuse");
    assert.ok(v.lines.includes("src/moved.mjs:3"), v.lines.join(","));
  } finally {
    h.cleanup();
  }
});

test("#875 a trailer on any commit of the strand applies to the landing's net diff", () => {
  const h = fixture();
  try {
    h.git(["checkout", "-q", "-B", "afk/staging"]);
    h.git(["commit", "-q", "--allow-empty", "-m", "#1: attest\n\nMoved-from: src/big.mjs"]);
    const tree = split(h, "#1: split big");
    assert.equal(score(h, tree).verdict, "pass");
  } finally {
    h.cleanup();
  }
});

test("#875 a wrong-path, glob, absolute, directory or unknown trailer refuses with the trailer named", () => {
  const h = fixture();
  try {
    for (const path of ["src/nowhere.mjs", "src/*.mjs", "/etc/passwd", "src", "../../big.mjs", "src/big.txt", "src\\big.mjs"]) {
      const problem = trailerProblem({ root: h.dir, base: h.baseSha, path });
      assert.ok(problem, path);
    }
    assert.equal(trailerProblem({ root: h.dir, base: h.baseSha, path: "src/big.mjs" }), null);
    const v = score(h, split(h, "#1: split big\n\nMoved-from: src/*.mjs\nMoved-from: src/nowhere.mjs"));
    assert.equal(v.verdict, "refuse");
    assert.equal(v.kind, "coverage");
    assert.match(v.detail, /invalid Moved-from trailer: src\/\*\.mjs, src\/nowhere\.mjs/);
    assert.equal(v.invalidMovedFrom.length, 2);
  } finally {
    h.cleanup();
  }
});

test("#875 the CLI takes the strand from --strand", () => {
  const h = fixture();
  try {
    const tree = split(h, "#1: split big\n\nMoved-from: src/big.mjs");
    const lcov = h.lcov("src/moved.mjs", 5);
    const run = (extra) => spawnSync("node", [join(SRC, "diffcov.mjs"), "--root", h.dir, "--base", h.baseSha, "--head", tree, "--lcov", lcov, ...extra], { encoding: "utf8" });
    assert.equal(run(["--strand", "afk/staging"]).status, 0);
    assert.equal(run([]).status, 1);
  } finally {
    h.cleanup();
  }
});

test("#875 a removed line shaped like a file header does not re-attribute later hunks", () => {
  const h = fixture();
  try {
    h.write("notes.txt", ["-- a/src/big.mjs", "keep", "gone one", "gone two"].join("\n") + "\n");
    h.git(["add", "-A"]);
    h.git(["commit", "-q", "-m", "notes"]);
    const b = h.git(["rev-parse", "HEAD"]).trim();
    h.write("notes.txt", ["keep", "gone one", "gone two"].join("\n").replace("gone one\ngone two", "x") + "\n");
    h.git(["add", "-A"]);
    h.git(["commit", "-q", "-m", "edit"]);
    const removed = removedLinesByFile({ root: h.dir, base: b, head: h.git(["rev-parse", "HEAD^{tree}"]).trim() });
    assert.deepEqual([...removed.keys()], ["notes.txt"]);
  } finally {
    h.cleanup();
  }
});

const REPLAY_BASE = "540c81c0d30c385104c2baa77a1f6341de5a229c";
const REPLAY_TIP = "6191f24fa3d06f2c005e330f3ed59a4e2039d635";
const hasReplay = spawnSync("git", ["-C", ROOT, "cat-file", "-e", `${REPLAY_BASE}^{commit}`]).status === 0 && spawnSync("git", ["-C", ROOT, "cat-file", "-e", `${REPLAY_TIP}^{commit}`]).status === 0;

test("#875 replay of the #727 split: the afksync.mjs move exempts most of its added lines (skipped when the history is absent)", { skip: !hasReplay }, () => {
  const h = fixture();
  try {
    const tree = execFileSync("git", ["-C", ROOT, "rev-parse", `${REPLAY_TIP}^{tree}`], { encoding: "utf8" }).trim();
    const added = addedLinesByFile({ root: ROOT, base: REPLAY_BASE, head: tree });    const rows = [...added.keys()].filter((p) => /^afk-run\/src\/.*\.mjs$/.test(p)).map((p) => {
      const n = execFileSync("git", ["-C", ROOT, "show", `${tree}:${p}`], { encoding: "utf8", maxBuffer: 1 << 28 }).split("\n").length - 1;
      return `TN:js\nSF:${p}\n${Array.from({ length: n }, (_, i) => `DA:${i + 1},0`).join("\n")}\nend_of_record`;
    });
    h.write("cap.info", rows.join("\n") + "\n");
    const lcovPath = join(h.dir, "cap.info");
    const without = scoreDiffCoverage({ root: ROOT, base: REPLAY_BASE, head: tree, lcovPath });
    const withMove = scoreDiffCoverage({ root: ROOT, base: REPLAY_BASE, head: tree, lcovPath, movedFrom: ["afk-run/src/afksync.mjs"] });
    assert.ok(without.movedHint.sources.includes("afk-run/src/afksync.mjs"));
    assert.ok(without.lines.length - withMove.lines.length > 1200, `${without.lines.length} -> ${withMove.lines.length}`);
  } finally {
    h.cleanup();
  }
});
