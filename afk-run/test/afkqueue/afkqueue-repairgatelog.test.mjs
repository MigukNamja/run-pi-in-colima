/**
 * #1009: a repair session sees the failing gate steps' own output and ends on the completion signal
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { failedStepNames, failingStepSections, stepSection } from "../../src/afksync/afksync-gatelog.mjs";
import { keepGateLog } from "../../src/afksync/afksync-mergedtree.mjs";
import { refusedResult } from "../../src/afksync/afksync-landing.mjs";
import { buildRepairPrompt, refusalCarry } from "../../src/afkq/afkq-prompt.mjs";

const LOG = [
  "== health",
  "   PASS health",
  "",
  "== prefixgroup",
  "   would move 2 files",
  "   fix: git mv a b",
  "",
  "== soft",
  "   PASS soft",
  "",
  "== summary",
  "   15 passed, 1 failed, 0 skipped",
  "   failed: prefixgroup",
  "",
  "soft-limit a lines=436 soft=200",
].join("\n");

test("#1009 the failed step names and their own sections are read from the gate log", () => {
  assert.deepEqual(failedStepNames(LOG), ["prefixgroup"]);
  assert.deepEqual(failedStepNames("no summary"), []);
  assert.equal(stepSection(LOG, "prefixgroup"), "== prefixgroup\n   would move 2 files\n   fix: git mv a b");
  assert.equal(stepSection(LOG, "missing"), null);
  assert.equal(failingStepSections(LOG), "== prefixgroup\n   would move 2 files\n   fix: git mv a b");
  assert.equal(failingStepSections("failed: gone"), "");
});

test("#1009 a section past the line bound keeps its heading and its last lines", () => {
  const long = ["== big", ...Array.from({ length: 200 }, (_, i) => `row ${i}`), "failed: big"].join("\n");
  const lines = stepSection(long, "big").split("\n");
  assert.equal(lines[0], "== big");
  assert.equal(lines[1], "...");
  assert.equal(lines.length, 60);
});

test("#1009 keepGateLog carries the failing sections and says the host log is unreachable from the sandbox", () => {
  const root = mkdtempSync(join(tmpdir(), "gatelog-"));
  const logPath = join(root, "afk-reconcile-1.log");
  writeFileSync(logPath, LOG);
  const kept = keepGateLog({ root, wt: join(root, "wt"), logPath, refusal: { kind: "suite", repair: "fix", mergeErr: "tail" } });
  assert.match(kept.failing, /would move 2 files/);
  assert.match(kept.repair, /does not mount it/);
});

test("#1009 the failing sections survive the refused result and the carry into the repair prompt", () => {
  const result = refusedResult("suite", [], "d", { repair: "fix", mergeErr: "tail", failing: "== prefixgroup\n   would move 2 files" });
  const carry = refusalCarry(result);
  assert.equal(carry.failing, "== prefixgroup\n   would move 2 files");
  const p = buildRepairPrompt({ refusal: { kind: "suite", detail: "d", ...carry }, recentCommits: [] });
  assert.match(p, /Failing steps' own output/);
  assert.match(p, /would move 2 files/);
  assert.ok(p.indexOf("would move 2 files") < p.indexOf("Captured output"));
  assert.deepEqual(refusalCarry({ repair: "x" }), { repair: "x" });
});

test("#1009 a refusal repair prompt tells the session to print the completion signal, even when the repair already landed", () => {
  const p = buildRepairPrompt({ refusal: { kind: "suite", detail: "d", repair: "fix it" }, recentCommits: [] });
  assert.match(p, /print `<promise>COMPLETE<\/promise>` on its own line and stop/);
  assert.match(p, /make no new commit and print it at once/);
});
