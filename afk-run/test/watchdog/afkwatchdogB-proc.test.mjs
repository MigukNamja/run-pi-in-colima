import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_TAIL_LINES, bounded, parseIo, readCmdline, readCwd, statSafe, tailFile } from "../../src/watchdogproc.mjs";

function scratch() {
  return mkdtempSync(join(tmpdir(), "afkwatchdogB-proc-"));
}

test("parseIo reads the byte counters processOf reports and skips a line that is not one", () => {
  const io = parseIo("read_bytes: 10\nwrite_bytes: 4096\nnot_a_counter: x\n");
  assert.equal(io.read_bytes, 10);
  assert.equal(io.write_bytes, 4096);
  assert.equal(io.not_a_counter, undefined);
  assert.deepEqual(parseIo(""), {});
});

test("readCmdline joins the NUL-separated argv of a /proc cmdline into one command line", () => {
  const root = scratch();
  try {
    const path = join(root, "cmdline");
    writeFileSync(path, "pi\0-p\0--mode\0json\0");
    assert.equal(readCmdline(path), "pi -p --mode json");
    assert.equal(readCmdline(join(root, "missing")), "");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("readCwd resolves the process cwd link and answers null for one that is gone", () => {
  const root = scratch();
  const target = join(root, "work");
  mkdirSync(target);
  const path = join(root, "cwd");
  symlinkSync(target, path);
  try {
    assert.equal(readCwd(path), target);
    assert.equal(readCwd(join(root, "gone")), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("statSafe reports the size of a regular file and refuses a directory or a missing path", () => {
  const root = scratch();
  try {
    const file = join(root, "out.log");
    writeFileSync(file, "0123456789");
    assert.equal(statSafe(file).size, 10);
    assert.equal(statSafe(root), null);
    assert.equal(statSafe(join(root, "gone")), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("tailFile reads the end of a file and caps the rows it reports", () => {
  const root = scratch();
  try {
    const file = join(root, "out.log");
    writeFileSync(file, `${Array.from({ length: MAX_TAIL_LINES + 5 }, (_, i) => `line ${i}`).join("\n")}\n`);
    const tail = tailFile(file);
    assert.equal(tail.length, MAX_TAIL_LINES);
    assert.equal(tail[0], "line 5");
    assert.equal(tail.at(-1), `line ${MAX_TAIL_LINES + 4}`);
    writeFileSync(file, "");
    assert.deepEqual(tailFile(file), []);
    assert.deepEqual(tailFile(join(root, "gone")), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("bounded flattens a multi-line record to one line and truncates it at the cap", () => {
  assert.equal(bounded("a\n  b\tc\n", 40), "a b c");
  assert.equal(bounded("abcdefghij", 5), "abcd…");
  assert.equal(bounded("abc", 10), "abc");
  assert.equal(bounded(null, 10), "");
});
