/**
 * The on-edit length pass (`scanners/src/ccnfile.py`), the layer-1 twin of the
 * `filelength` gate: what an editor session sees the moment it saves. It runs
 * the same two judgements over the files a session touched — the absolute
 * ceiling, and the cap-crossing rule that measures what the change adds rather
 * than what the file weighs when it lands.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { writeTree } from "./ccnscan/helpers.mjs";

const REPO = resolve(import.meta.dirname, "..", "..");
const SCANNER = resolve(REPO, "scanners", "src", "ccnfile.py");

const code = (n) => Array.from({ length: n }, (_, i) => `const v${i} = ${i};`).join("\n") + "\n";

function tree(files, { commit = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), "ccnfile-"));
  writeTree(root, files);
  if (commit) {
    for (const args of [["init", "-q"], ["add", "-A"], ["-c", "user.email=g@t", "-c", "user.name=g", "commit", "-qm", "base"]])
      spawnSync("git", args, { cwd: root, encoding: "utf8" });
  }
  return root;
}

function judge(root, base, rel, files) {
  writeTree(root, files);
  const r = spawnSync("python3", [SCANNER, root, base, rel], { cwd: REPO, encoding: "utf8" });
  assert.equal(r.status, 0, `ccnfile exited ${r.status} (${r.signal}) judging ${rel} in ${root}: ${r.stderr.trim().split("\n").slice(-3).join(" | ")}`);
  return r.stdout.trim().split("\n").filter(Boolean);
}

test("the pass refuses a file over its ceiling whatever the change did", () => {
  const root = tree({ "big.mjs": code(320) });
  try {
    const out = judge(root, "HEAD", "big.mjs", { "big.mjs": code(320) });
    assert.deepEqual(out, ["big.mjs: 320 lines > ceiling 300"], `a 320-line file must be refused on its own length, got ${JSON.stringify(out)}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("#660: the additions are the change's own lines, not line indices — a one-line edit of a 250-line file is clean", () => {
  const root = tree({ "grow.mjs": code(250) });
  try {
    const edited = code(250).replace("const v0 = 0;", "const v0 = 1;");
    const out = judge(root, "HEAD", "grow.mjs", { "grow.mjs": edited });
    assert.deepEqual(out, [], `a one-line edit of a 250-line file adds one line, and the reach must read 251 under the ceiling of 300, got ${JSON.stringify(out)}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("#657: the rule reads what a change adds, not what the file weighs when it lands", () => {
  const root = tree({ "grow.mjs": code(250) });
  try {
    const grown = judge(root, "HEAD", "grow.mjs", { "grow.mjs": code(235) + code(60) });
    assert.match(grown.join("\n"), /^grow\.mjs: 310 lines by the change's additions > ceiling 300, and at 295 it must come to soft 200$/, `a change that carries a 250-line file past 300 and trims it back to 295 has crossed, got ${JSON.stringify(grown)}`);
    const paid = judge(root, "HEAD", "grow.mjs", { "grow.mjs": code(180) + code(20) });
    assert.deepEqual(paid, [], `the same change landing the file at 200 pays the crossing down, got ${JSON.stringify(paid)}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a change that grows a file already past the soft cap without crossing the ceiling is not the pass's business", () => {
  const root = tree({ "mid.mjs": code(250) });
  try {
    const out = judge(root, "HEAD", "mid.mjs", { "mid.mjs": code(250) + code(40) });
    assert.deepEqual(out, [], `250 plus 40 reaches 290, under the ceiling of 300, so the crossing rule has nothing to refuse, got ${JSON.stringify(out)}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a new code file over the soft cap carries the Soft-limit trailer instruction, and one under it is clean", () => {
  const root = tree({}, { commit: true });
  try {
    const over = judge(root, "HEAD", "fresh.mjs", { "fresh.mjs": code(210) });
    assert.match(over.join("\n"), /^fresh\.mjs: 210 lines > soft 200 in a new file \(needs a Soft-limit trailer\)$/, `a new file past the soft cap must say what clears it, got ${JSON.stringify(over)}`);
    const under = judge(root, "HEAD", "small.mjs", { "small.mjs": code(50) });
    assert.deepEqual(under, [], `a new 50-line file is inside the soft cap, got ${JSON.stringify(under)}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("JSON data answers to the 400-line ceiling and to no soft cap at all", () => {
  const root = tree({}, { commit: true });
  try {
    const data = JSON.stringify(Array.from({ length: 300 }, (_, i) => i), null, 2);
    writeFileSync(join(root, "table.json"), `${data}\n`);
    const r = spawnSync("python3", [SCANNER, root, "HEAD", "table.json"], { cwd: REPO, encoding: "utf8" });
    assert.equal(r.status, 0, `ccnfile exited ${r.status} on the 302-line JSON file: ${r.stderr.trim()}`);
    assert.equal(r.stdout.trim(), "", `a new JSON file past the soft cap of code but under the data ceiling is clean — JSON has no soft cap to come down to, got ${JSON.stringify(r.stdout)}`);
    const over = judge(root, "HEAD", "huge.json", { "huge.json": JSON.stringify(Array.from({ length: 420 }, (_, i) => i), null, 2) });
    assert.match(over.join("\n"), /^huge\.json: \d+ lines > ceiling 400$/, `a JSON file past the data ceiling must be refused, got ${JSON.stringify(over)}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});