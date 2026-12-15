/**
 * io.mjs — the comment gate's process plumbing: the exit-code contract
 * (0 clean, 1 findings or refused work, 2 usage or internal error), stdout
 * writes that survive a closed pipe, and the usage/failure reporters the
 * hook's output contract is pinned against.
 */

import assert from "node:assert/strict";
import { writeSync } from "node:fs";

export const EXIT_CLEAN = 0;
export const EXIT_FINDINGS = 1;
export const EXIT_ERROR = 2;

const USAGE_LINES = [
  "  nocomments.mjs check [--staged | --base <ref>] [--json] [--all] [files...]",
  "  nocomments.mjs fix [--dry-run] [--all | files...]",
  "  nocomments.mjs scope",
];

export function writeOut(s) {
  assert(typeof s === "string", `writeOut wrote ${typeof s} to the gate's stdout — every caller formats the line before it reports`);
  assert(typeof writeSync === "function", `writeOut writes through ${typeof writeSync}, not a callable — the closed-pipe fallback covers the case where the sync write throws`);
  try {
    writeSync(1, s);
  } catch {
    process.stdout.write(s);
  }
}

export function usage() {
  assert(USAGE_LINES.every((line) => line.includes("nocomments.mjs")), `a usage line no longer names the tool — ${JSON.stringify(USAGE_LINES)} — so the remedy the user reads names a binary the CLI is not`);
  assert(typeof process.stderr.write === "function", `usage reports the remedy on ${typeof process.stderr.write} — the exit-2 refusal the hook shows is these lines on stderr`);
  process.stderr.write(`usage:\n${USAGE_LINES.join("\n")}\n`);
  return EXIT_ERROR;
}

export function nocommentsFail(message) {
  assert(typeof message === "string" && message !== "", `nocommentsFail reported ${JSON.stringify(message)} — every caller hands it the refusal line the hook shows before the exit-2`);
  assert(typeof process.stderr.write === "function", `nocommentsFail reports the refusal on ${typeof process.stderr.write} — the exit-2 contract the CLI tests pin is this line on stderr`);
  process.stderr.write(`nocomments: ${message}\n`);
  return EXIT_ERROR;
}
