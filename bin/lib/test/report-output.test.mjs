/**
 * #423: output-directory semantics — explicit --out as given, the
 * collision suffix instead of a clobber, the .scratch/reports/<UTC stamp>
 * default, and the bad-argument refusals that exit 2 before report work.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ROOT, fixture, green, run } from "./report-helpers.mjs";

test("#423 an explicit output directory is used as given, and a rerun suffixes instead of clobbering", () => {
  const f = fixture();
  try {
    const base = join(f.dir, "reports");
    const env = green(f);
    const first = run(["--out", base], env);
    assert.equal(first.status, 0, first.stdout + first.stderr);
    const second = run(["--out", base], env);
    assert.equal(second.status, 0, second.stdout + second.stderr);
    assert.ok(existsSync(join(base, "SUMMARY.md")), "the first run writes the directory the flag names");
    assert.ok(existsSync(join(base + "-2", "SUMMARY.md")), "a collision suffixes the second run, never clobbers");
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("#423 the default output directory is .scratch/reports/<UTC stamp>", () => {
  const f = fixture();
  const stamp = `20260101T${String(Date.now() % 100000).padStart(6, "0")}Z`;
  const target = join(ROOT, ".scratch", "reports", stamp);
  try {
    const r = run([], green(f, { REPORT_STAMP: stamp }));
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.ok(existsSync(join(target, "SUMMARY.md")), "with no --out the run lands under .scratch/reports/<stamp>/");
    assert.match(r.stdout, new RegExp(stamp), "the printed path names the stamp");
  } finally {
    rmSync(target, { recursive: true, force: true });
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("#423 an unknown argument refuses with exit 2 before any report work", () => {
  const unknown = run(["--nope"]);
  assert.equal(unknown.status, 2, unknown.stdout + unknown.stderr);
  assert.match(unknown.stderr, /unknown argument --nope/);
});

test("#423 an unknown step name refuses with exit 2", () => {
  const badStep = run(["--only", "architecture"]);
  assert.equal(badStep.status, 2, badStep.stdout + badStep.stderr);
  assert.match(badStep.stderr, /unknown step architecture/);
});

test("#423 a flag with no value refuses with exit 2", () => {
  const emptyStep = run(["--only="]);
  assert.equal(emptyStep.status, 2, emptyStep.stdout + emptyStep.stderr);
  const noValue = run(["--out"]);
  assert.equal(noValue.status, 2, noValue.stdout + noValue.stderr);
  assert.match(noValue.stderr, /--out needs a directory/);
});

test("#423 --trace takes neither a value nor a word", () => {
  const traceValue = run(["--trace=1"]);
  assert.equal(traceValue.status, 2, traceValue.stdout + traceValue.stderr);
  assert.match(traceValue.stderr, /--trace takes no value/);
  const traceWord = run(["--trace", "yes"]);
  assert.equal(traceWord.status, 2, traceWord.stdout + traceWord.stderr);
  assert.match(traceWord.stderr, /unknown argument yes/);
});

test("#423 --help prints the usage, and the usage names the trace flag and what the default gives up", () => {
  const help = run(["--help"]);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /usage: bin\/report\.sh/);
  assert.match(help.stdout, /\[--trace\]/, "the usage line names the trace flag");
  assert.match(help.stdout, /gives that table up/, "the usage names what the default gives up");
});
