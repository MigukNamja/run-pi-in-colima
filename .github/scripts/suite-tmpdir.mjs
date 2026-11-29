import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const makeSuiteTmp = (base = tmpdir()) => mkdtempSync(join(base, "suite-tmp-"));

export const reapSuiteTmp = (dir) => {
  let left = [];
  try {
    left = readdirSync(dir);
  } catch {
    return left;
  }
  rmSync(dir, { recursive: true, force: true });
  return left;
};

export const leakLine = (left) => {
  if (left.length === 0) return "";
  const shown = left.slice(0, 10).join(", ");
  const more = left.length > 10 ? `, +${left.length - 10} more` : "";
  return `test-parallel: ${left.length} temp entries left behind by tests (removed): ${shown}${more}`;
};
