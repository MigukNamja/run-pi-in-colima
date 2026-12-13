#!/usr/bin/env node
/**
 * assertions-gate.mjs — the lexical assertion floor on changed test files
 * (#648, gates.md row "assertions").
 *
 * A `test()`/`it()` block added or modified by the branch's diff whose body
 * contains no assertion is the one failure class every other gate passes:
 * the census pins refuse a missing file and a missing reference, and a block
 * that only calls a helper is green. This gate refuses exactly that, lexically
 * — the mechanical floor under the reviewer's judgement, never a replacement
 * for it.
 *
 * Scope: files ending in `.test.mjs` (the globs the repo's suites own) that
 * the diff `git diff -U0 --no-color -M <base>..<head>` touches; a block is in
 * scope when its line range intersects a hunk's added range `[c, c+d)`, and a
 * deletion-only hunk (`d == 0`) scopes the block enclosing the anchor line `c`
 * — deleting a block's only assertion adds no line, so a scope built on added
 * lines alone would pass exactly the regression this gate refuses. A pure
 * rename (`-M` reports it with no content hunks) is out of scope by decision:
 * the floor judges changes to assertions, and a pure rename changes none. A
 * pre-existing assertion-free block the diff does not touch is out of scope —
 * no baseline file, no grandfather list.
 *
 * Rule: a block passes when its body carries a direct assertion token
 * (`assert`-family calls, `expect(`, the node:test context's `t.assert`), or
 * when a call in it resolves to a same-file function whose own body (bounded
 * depth, cycle-guarded) carries one, or when an unresolved helper is covered
 * by a vetted entry (.github/scripts/assertions-vetted.json — hash-pinned,
 * the scanner re-checks the target), or when the block's normalized body hash
 * carries an allowlist entry (.github/scripts/assertions-allowlist.json —
 * sha256 + because, the comment-gate precedent). A no-op helper satisfies
 * nothing: a name pattern would be a bypass. Unparsable input fails loudly.
 *
 * Interface (verify-local's step `assertions` is the only caller):
 *   node .github/scripts/assertions-gate.mjs --base <ref> [--head <ref>]
 *   exit 0 — clean; 1 — at least one flagged (or unparsable) block, named by
 *   file, line and title with the rule that would have satisfied it;
 *   2 — the scan could not run (usage, git error, unparsable diff).
 */
import assert from "node:assert/strict";

export { UnparsableError } from "./assertionslib/lexcore.mjs";
export { maskJs } from "./assertionslib/mask.mjs";
export { assertBalanced, extractBlocks } from "./assertionslib/blocks.mjs";
export { hasAssertionToken, helperCallsIn, helperAsserts } from "./assertionslib/helpers.mjs";
export { parseHunks, blockInScope, run } from "./assertionslib/scan.mjs";

import { run } from "./assertionslib/scan.mjs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const USAGE = "usage: node .github/scripts/assertions-gate.mjs --base <ref> [--head <ref>]\n";

function usage() {
  assert(typeof USAGE === "string" && USAGE.length > 0, `usage writes the ${USAGE.length} characters of help the two wrong-invocation paths hand the operator, and a blank one leaves whoever typed the gate with no way to learn the flag it wants`);
  assert(USAGE.startsWith("usage:"), `usage wrote ${JSON.stringify(USAGE.slice(0, 12))} where the operator expects a line naming the flags, and help that does not read as help looks like gate output from a run that never started`);
  process.stderr.write(USAGE);
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isMain) {
  const args = process.argv.slice(2);
  let base = null;
  let head = "HEAD";
  for (let k = 0; k < args.length; k++) {
    if (args[k] === "--base" && args[k + 1]) { base = args[++k]; continue; }
    if (args[k] === "--head" && args[k + 1]) { head = args[++k]; continue; }
    usage();
    process.exit(2);
  }
  if (!base) {
    usage();
    process.exit(2);
  }
  try {
    process.exit(run({ base, head }));
  } catch (e) {
    process.stderr.write(`assertions: the scan could not run — ${e.message}\n`);
    process.exit(2);
  }
}
