import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function withScratch(prefix, fn) {
  assert(
    typeof prefix === "string" && prefix.length > 0,
    `withScratch: the prefix names the suite's own scratch ("safecurl-"), so a leftover directory can be traced back to the suite that made it — an empty one leaves the residue anonymous`,
  );
  assert(
    typeof fn === "function",
    "withScratch: the body must be a function taking the scratch directory — anything else returns without ever running it, and the directory stays on disk",
  );
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
