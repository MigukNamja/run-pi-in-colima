import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { runBaselineAttempt } from "../../src/afkq/afkq-baseline.mjs";

const base = { gate: { argv: [process.execPath, "-e", ""], timeoutSecs: 30 }, attempt: 1, stamp: "s", now: Date.now, range: null };

function scratch() {
  const root = mkdtempSync(join(tmpdir(), "baselinelog-"));
  mkdirSync(join(root, ".sandcastle", "logs"), { recursive: true });
  return root;
}

test("#1550 a baseline log that was never written reads as empty output", async () => {
  const root = scratch();
  try {
    const a = await runBaselineAttempt({ ...base, root, gate: { argv: [process.execPath, "-e", `require("node:fs").rmSync(${JSON.stringify(join(root, ".sandcastle", "logs", "baseline-s-a1.log"))},{force:true})`], timeoutSecs: 30 } });
    assert.equal(a.output, "");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("#1550 a baseline log that cannot be read surfaces its error instead of empty output", async () => {
  const root = scratch();
  try {
    const log = JSON.stringify(join(root, ".sandcastle", "logs", "baseline-s-a1.log"));
    const swap = `const f=require("node:fs");f.rmSync(${log},{force:true});f.mkdirSync(${log})`;
    await assert.rejects(runBaselineAttempt({ ...base, root, gate: { argv: [process.execPath, "-e", swap], timeoutSecs: 30 } }), { code: "EISDIR" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
