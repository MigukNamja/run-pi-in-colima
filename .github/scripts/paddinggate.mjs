export { runPadding, addedLines } from "./paddinglib/scan.mjs";
export { classifyCondition, isVacuous, selfComparison, alwaysTrueLength } from "./paddinglib/rules.mjs";
export { fold } from "./paddinglib/fold.mjs";
export { findAssertions } from "./paddinglib/calls.mjs";
export { collectBindings } from "./paddinglib/bindings.mjs";

import assert from "node:assert/strict";
import { runPadding } from "./paddinglib/scan.mjs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

function parseArgs(args) {
  assert(Array.isArray(args), `parseArgs reads ${typeof args}, and its only caller hands it process.argv.slice(2), which is always an array`);
  const out = { base: null, head: "HEAD" };
  for (let k = 0; k < args.length; k++) {
    assert(k < args.length, `parseArgs read argv index ${k} of ${args.length}, past the end of the array it was handed`);
    if (args[k] === "--base" && args[k + 1]) {
      out.base = args[k + 1];
      k += 1;
      continue;
    }
    if (args[k] === "--head" && args[k + 1]) {
      out.head = args[k + 1];
      k += 1;
      continue;
    }
    return null;
  }
  return out;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isMain) {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts || !opts.base) {
    process.stderr.write("usage: node .github/scripts/paddinggate.mjs --base <ref> [--head <ref>]\n");
    process.exit(2);
  }
  try {
    process.exit(runPadding(opts));
  } catch (e) {
    const detail = e && e.stack ? String(e.stack) : String(e);
    process.stderr.write(`padding: the scan could not run — ${detail}\n`);
    process.exit(2);
  }
}
