/**
 * Seam: the source-level pins of the AFK_GATE_STAGING split (#823) — where endOfRunSync may be called, and what gateStaging may not touch.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { queueModuleNames } from "../afkqueue/queuesource.mjs";

const SRC = resolve(import.meta.dirname, "..", "..", "src");

test("#823 invariant: endOfRunSync is called from startup, the exit funnel, and the flag-off arm only", () => {
  const sites = [];
  for (const file of [...queueModuleNames(), "afkoutcome.mjs"]) {
    const lines = readFileSync(join(SRC, file), "utf8").split("\n");
    let fn = null;
    lines.forEach((line, i) => {
      const m = line.match(/^(?:export )?(?:async )?function (\w+)/);
      if (m) fn = m[1];
      if (line.includes("endOfRunSync(")) sites.push({ file, fn, line, at: i });
    });
  }
  const names = sites.map((s) => `${s.file}:${s.fn}`).sort();
  assert.deepEqual(names, ["afkoutcome.mjs:landFailedSessionWork", "afkq/afkq-exitlanding.mjs:exitLanding", "afkq/afkq-startup.mjs:startupBoundarySync"]);
  const failed = sites.find((s) => s.fn === "landFailedSessionWork");
  assert.match(failed.line, /syncArgs\.gateStaging \? await gateStaging\(/, "the per-session call is the flag-off arm of a ternary");
});

test("#823 the gateStaging body never runs the preflight, a merge, or onLanded", () => {
  const src = readFileSync(join(SRC, "afksync.mjs"), "utf8");
  const body = src.slice(src.indexOf("export async function gateStaging("), src.indexOf("export function sessionBoundary("));
  assert.doesNotMatch(body, /preflight\(|["']merge["'], "--ff-only|callOnLanded|land\(|"HEAD"/);
});
