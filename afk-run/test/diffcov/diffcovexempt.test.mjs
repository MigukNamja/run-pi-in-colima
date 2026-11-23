import assert from "node:assert/strict";
import test from "node:test";
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const SRC = join(ROOT, "afk-run", "src");

test("#866 every shell file under .github/scripts/verifylocallib is exempt wiring, so the split-out step bodies are never untraceable", async () => {
  const { classifyPath } = await import(join(SRC, "diffcov.mjs"));
  const dir = join(ROOT, ".github", "scripts", "verifylocallib");
  const shells = readdirSync(dir).filter((f) => f.endsWith(".sh"));
  assert.ok(shells.length > 0);
  for (const f of shells) {
    assert.equal(classifyPath(`.github/scripts/verifylocallib/${f}`).kind, "exempt-shell", f);
  }
});
