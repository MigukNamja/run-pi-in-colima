import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const REPO = resolve(import.meta.dirname, "..", "..", "..");
const MODULE = resolve(REPO, "scripts", "suiteprocs.py");
const STUB = resolve(REPO, "harness", "fixtures", "suiteprocs", "darwin-orphan.py");

const EXPECTED = [
  "orphan found though never seen with a live parent",
  "the other orphan found too",
  "the runner is never adopted",
  "our own pid is never adopted",
  "launchd is never adopted",
  "launchd is in the table, as on a real machine",
  "a keyless process we never watched is left alone",
  "a keyed process that started before us is left alone",
  "a keyless child we watched while its parent lived is tracked",
  "an orphan with no environment of its own is still adopted",
  "a keyless orphan we never watched is still left alone",
  "an orphan in our group we never watched is adopted",
  "an orphan that left our group is left alone",
  "a keyed orphan we never watched is still adopted",
  "a reused pid with no supervisor key is not adopted",
  "an unparseable start time is not adopted",
  "an orphan still attributes to its test",
  "live descendants are not orphans",
  "a described start time is text, the only form sole_candidate can read",
  "the runner's group is still known after the runner has exited",
];

function stub(modulePath) {
  return spawnSync("python3", [STUB, modulePath], { cwd: REPO, encoding: "utf8" });
}

test("the darwin process layer adopts an orphan the ancestry walk cannot see", () => {
  const r = stub(MODULE);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const label of EXPECTED) {
    assert.ok(r.stdout.includes(`[ok] ${label}`), `check did not pass: ${label}\n${r.stdout}`);
  }
  const passed = r.stdout.split("\n").filter((line) => line.includes("[ok]")).length;
  assert.equal(passed, EXPECTED.length, "the stub grew or shrank; update the pin\n" + r.stdout);
});

test("the stub rejects a ps call that lost its format flag", () => {
  const source = readFileSync(MODULE, "utf8");
  const broken = source.replaceAll(', "-o", PS_ENV_COLS]', ", PS_ENV_COLS]");
  assert.notEqual(broken, source, "the -o form moved; this pin no longer proves anything");
  const dir = mkdtempSync(join(tmpdir(), "suiteprocs-"));
  const path = join(dir, "suiteprocs.py");
  writeFileSync(path, broken);
  assert.notEqual(stub(path).status, 0, "the stub passed a malformed ps call");
});

test("the stub rejects an orphan rule that ignores launchd", () => {
  const source = readFileSync(MODULE, "utf8");
  const broken = source.replace("if ppid != 1 and ppid != pid and ppid in _table:", "if ppid != pid and ppid in _table:");
  assert.notEqual(broken, source, "the launchd clause moved; this pin no longer proves anything");
  const dir = mkdtempSync(join(tmpdir(), "suiteprocs-"));
  const path = join(dir, "suiteprocs.py");
  writeFileSync(path, broken);
  assert.notEqual(stub(path).status, 0, "the stub adopted through a launchd parent");
});