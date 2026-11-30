import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SUN_PATH_BUDGET = 100;
const LONGEST_SOCK_LEAF = "/herdr.sock";
const SHORT_ROOT = "/tmp";

export function sockDir(prefix) {
  const root = tmpdir();
  const worst = root.length + 1 + prefix.length + 6 + LONGEST_SOCK_LEAF.length;
  return mkdtempSync(join(worst > SUN_PATH_BUDGET ? SHORT_ROOT : root, prefix));
}
