/**
 * io.mjs — the comment gate's process plumbing: the exit-code contract
 * (0 clean, 1 findings or refused work, 2 usage or internal error), stdout
 * writes that survive a closed pipe, and the usage/failure reporters the
 * hook's output contract is pinned against.
 */

import { writeSync } from "node:fs";

export const EXIT_CLEAN = 0;
export const EXIT_FINDINGS = 1;
export const EXIT_ERROR = 2;

export function writeOut(s) {
  try {
    writeSync(1, s);
  } catch {
    process.stdout.write(s);
  }
}

export function usage() {
  process.stderr.write(`usage:
  nocomments.mjs check [--staged | --base <ref>] [--json] [--all] [files...]
  nocomments.mjs fix [--dry-run] [--all | files...]
  nocomments.mjs scope
`);
  return EXIT_ERROR;
}

export function fail(message) {
  process.stderr.write(`nocomments: ${message}\n`);
  return EXIT_ERROR;
}
