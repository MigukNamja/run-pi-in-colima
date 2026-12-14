/**
 * Seam: the two halves of one diff must name the same paths. The -U0 diff
 * keys each file from its `+++` header and the name-status diff from its -z
 * record, and check reads content for the second under the first; a path the
 * two key differently is dropped as out of range, so the gate passes added
 * lines it never read (#2062). Each case here ends that by refusing rather
 * than by answering clean, and together they read every status record the
 * name-status parser classifies: one path, two paths, and one it cannot.
 */
import { spawnSync } from "node:child_process";
import { rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { parseNameStatus } from "../src/nocomments/git.mjs";
import { withTempRepo, checkIn } from "./lib/gate-harness.mjs";

const BANNED = "// BANNED COMMENT that must be caught by the gate";

function bannedFile(dir, p) {
  writeFileSync(join(dir, p), `export const a=1;\n${BANNED}\n`);
}

test("a type change no longer ends the name-status list", () => {
  withTempRepo((dir, g) => {
    writeFileSync(join(dir, "real.txt"), "text\n");
    g(["add", "real.txt"]);
    g(["commit", "-q", "-m", "addreal"]);
    rmSync(join(dir, "real.txt"));
    symlinkSync("app.sh", join(dir, "real.txt"));
    g(["add", "real.txt"]);
    bannedFile(dir, "zzz.mjs");
    g(["add", "zzz.mjs"]);
    assert.match(g(["diff", "--cached", "--name-status"]), /^T\treal\.txt$/m, "the fixture must stage a type change, or this proves nothing about how one is read");
    const r = checkIn(dir, ["--staged"]);
    assert.equal(r.status, 1, `a T record sorts before zzz.mjs, and stopping the parse there left the gate at ${r.status} over a staged banned comment it never looked at: ${JSON.stringify(r.stdout)}${r.stderr}`);
    assert.match(r.stdout, /^zzz\.mjs:2: /, `the path after the type change was never reached: ${JSON.stringify(r.stdout)}`);
  });
});

test("an unmerged entry no longer ends the name-status list", () => {
  withTempRepo((dir, g) => {
    writeFileSync(join(dir, "c.txt"), "base\n");
    g(["add", "c.txt"]);
    g(["commit", "-q", "-m", "base"]);
    g(["checkout", "-q", "-b", "side"]);
    writeFileSync(join(dir, "c.txt"), "side\n");
    g(["commit", "-qam", "side"]);
    g(["checkout", "-q", "main"]);
    writeFileSync(join(dir, "c.txt"), "main\n");
    g(["commit", "-qam", "main"]);
    spawnSync("git", ["merge", "side"], { cwd: dir, encoding: "utf8" });
    bannedFile(dir, "zzz.mjs");
    g(["add", "zzz.mjs"]);
    assert.match(g(["status", "--porcelain"]), /^UU/, "the fixture must carry an unmerged entry, or this proves nothing about how one is read");
    const r = checkIn(dir, ["--staged"]);
    assert.equal(r.status, 1, `an unmerged U record sorts before zzz.mjs, and stopping the parse there left the gate at ${r.status} over a staged banned comment: ${JSON.stringify(r.stdout)}${r.stderr}`);
    assert.match(r.stdout, /^zzz\.mjs:2: /, `the path after the unmerged entry was never reached: ${JSON.stringify(r.stdout)}`);
  });
});

test("every exotic path reaches both halves of the diff on one key", () => {
  withTempRepo((dir, g) => {
    const exotic = ["has space.mjs", 'sp caf"x.mjs', "caféü.mjs", "back\\slash.mjs"];
    for (const p of exotic) bannedFile(dir, p);
    g(["add", "-A"]);
    const r = checkIn(dir, ["--staged"]);
    assert.equal(r.status, 1, `the gate exited ${r.status} over four staged files that each carry a banned comment on line 2; a path the +++ header and the -z record key differently is dropped as out of range: ${JSON.stringify(r.stdout)}${r.stderr}`);
    for (const p of exotic) {
      assert.ok(r.stdout.includes(`${p}:2: `), `no finding named ${JSON.stringify(p)} at line 2, so that path's added lines were skipped: ${JSON.stringify(r.stdout)}`);
    }
  });
});

test("a rename record reads its destination and the lines added there", () => {
  withTempRepo((dir, g) => {
    const body = Array.from({ length: 10 }, (_, i) => `export const v${i}=${i};`).join("\n");
    writeFileSync(join(dir, "from.mjs"), `${body}\n`);
    g(["add", "from.mjs"]);
    g(["commit", "-q", "-m", "addfrom"]);
    g(["mv", "from.mjs", "to.mjs"]);
    writeFileSync(join(dir, "to.mjs"), `${body}\n${BANNED}\n`);
    g(["add", "to.mjs"]);
    assert.match(g(["diff", "--cached", "--name-status"]), /^R\d+\tfrom\.mjs\tto\.mjs$/m, "the fixture must stage a rename, or this proves nothing about the record that carries two paths");
    assert.deepEqual(parseNameStatus("R100\0from.mjs\0to.mjs\0"), [{ status: "R100", dst: "to.mjs" }], "the two-path record did not yield its destination, so a rename's added lines have no path to be read under");
    const r = checkIn(dir, ["--staged"]);
    assert.equal(r.status, 1, `a staged rename carrying a banned comment on line 11 of its destination exited ${r.status}: ${JSON.stringify(r.stdout)}${r.stderr}`);
    assert.match(r.stdout, /^to\.mjs:11: /, `the finding never named the rename's destination at the added line: ${JSON.stringify(r.stdout)}`);
  });
});

test("a status the parser cannot read still costs its own entry, never a stop", () => {
  assert.deepEqual(
    parseNameStatus("A\0kept.mjs\0?\0skipped.mjs\0"),
    [{ status: "A", dst: "kept.mjs" }, { status: "?", dst: "skipped.mjs" }],
    `an unclassifiable status must still yield its path: reading it as one path keeps the list whole, while stopping there left every file after it unchecked and answered a diff the gate could not read as a clean one`,
  );
});