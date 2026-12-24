#!/usr/bin/env node
import assert from "node:assert/strict";

export { UnparsableError } from "./assertionslib/lexcore.mjs";
export { maskJs } from "./assertionslib/mask.mjs";
export { assertBalanced, extractBlocks } from "./assertionslib/blocks.mjs";
export { hasAssertionToken, helperCallsIn, helperAsserts } from "./assertionslib/helpers.mjs";
export { parseHunks, blockInScope, scanChangedTests } from "./assertionslib/scan.mjs";

import { scanChangedTests } from "./assertionslib/scan.mjs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const USAGE = "usage: node .github/scripts/assertions-gate.mjs --base <ref> [--head <ref>]\n";

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isMain) {
  const args = process.argv.slice(2);
  let base = null;
  let head = "HEAD";
  for (let k = 0; k < args.length; k++) {
    if (args[k] === "--base" && args[k + 1]) { base = args[++k]; continue; }
    if (args[k] === "--head" && args[k + 1]) { head = args[++k]; continue; }
    process.stderr.write(USAGE);
    process.exit(2);
  }
  if (!base) {
    process.stderr.write(USAGE);
    process.exit(2);
  }
  try {
    process.exit(scanChangedTests({ base, head }));
  } catch (e) {
    process.stderr.write(`assertions: the scan could not run — ${e.message}\n`);
    process.exit(2);
  }
}
