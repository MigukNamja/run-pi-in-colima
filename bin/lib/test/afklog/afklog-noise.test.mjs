import assert from "node:assert/strict";

import { test } from "node:test";

import { banner, decorate } from "./afklog-helpers.mjs";

test("#181 noise: the runner's startup pair collapses into one pointer line", () => {
  const branch = "sandcastle/20261022-085941-3faad7";
  const logpath = `.sandcastle/logs/main-${branch.replace(/\//g, "-")}.log`;
  const input = `[Agent] Started on branch ${branch}\n  tail -f ${logpath}\n`;
  assert.equal(
    decorate(input),
    `  agent branch: ${branch} · raw run log: tail -F ${logpath}\n`,
    "both noise lines are replaced by exactly one pointer line",
  );
});

test("#181 noise: a lone tail-f line (drifted pair) passes through byte-identical", () => {
  const line = "  tail -f .sandcastle/logs/main-sandcastle-1.log";
  assert.equal(decorate(`${line}\n`), `${line}\n`, "no pending branch → no rewrite, no crash");
});

test("#181 noise: a lone branch line degrades to a branch-only pointer, then passthrough resumes", () => {
  const branch = "sandcastle/20261022-085941-3faad7";
  assert.equal(
    decorate(`[Agent] Started on branch ${branch}\nIteration 1/20\n`),
    `  agent branch: ${branch}\n${banner("▶ ITERATION 1/20")}`,
    "the never-arriving tail-f line flushes the pending pointer deterministically",
  );
});

test("#181 noise: two branch lines in a row flush the first, pointer still exact", () => {
  const out = decorate("[Agent] Started on branch sandcastle/a\n[Agent] Started on branch sandcastle/b\n  tail -f .sandcastle/logs/main-b.log\n");
  assert.equal(out, "  agent branch: sandcastle/a\n  agent branch: sandcastle/b · raw run log: tail -F .sandcastle/logs/main-b.log\n");
});

test("#181 noise: the pair embedded in a live stream — pointer inserted, banners and prose untouched", () => {
  const branch = "sandcastle/20261022-085941-3faad7";
  const logpath = `.sandcastle/logs/main-${branch.replace(/\//g, "-")}.log`;
  const input = [
    "==> AFK run starting",
    `[Agent] Started on branch ${branch}`,
    `  tail -f ${logpath}`,
    "Iteration 1/20",
    "AFK✔ #167 closed",
  ];
  const expected =
    "==> AFK run starting\n" +
    `  agent branch: ${branch} · raw run log: tail -F ${logpath}\n` +
    banner("▶ ITERATION 1/20") +
    banner("✓ ISSUE #167 : [title unresolved]");
  assert.equal(decorate(input.join("\n") + "\n"), expected);
});

test("#181 noise: the raw capture keeps both noise lines byte-identical (the raw sink is tee-BEFORE-awk)", () => {
  const branch = "sandcastle/20261022-085941-3faad7";
  const raw = `[Agent] Started on branch ${branch}\n  tail -f .sandcastle/logs/main-${branch.replace(/\//g, "-")}.log\n`;
  assert.match(raw, /^\[Agent\] Started on branch sandcastle\/[0-9]+-[0-9]+-[0-9a-f]+\n/, "branch line: the exact upstream printFileDisplayStartup shape");
  assert.match(raw, /^  tail -f \.sandcastle\/logs\/main-sandcastle-[0-9]+-[0-9]+-[0-9a-f]+\.log\n/m, "tail-f line: two-space indent, the upstream dim hint's plain bytes (branch slashes sanitized)");
});
