import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { maskJs, extractBlocks, assertBalanced, hasAssertionToken, helperAsserts, helperCallsIn, parseHunks, blockInScope, UnparsableError } from "../../../../.github/scripts/assertions-gate.mjs";
import { cpTree } from "../../../../harness/lib/cptree.mjs";

export const ROOT = join(import.meta.dirname, "..", "..", "..", "..");
export const GATE = join(ROOT, ".github", "scripts", "assertions-gate.mjs");
export const normText = (s) => s.replace(/\s+/g, " ").trim();
export const sha256Hex = (s) => createHash("sha256").update(s, "utf8").digest("hex");

export function runAssertionsGate(args, cwd, env = {}) {
  const r = spawnSync(process.execPath, [GATE, ...args], { cwd, encoding: "utf8", env: { ...process.env, ...env } });
  return { status: r.status, stdout: r.stdout || "", stderr: r.stderr || "", out: `${r.stdout || ""}${r.stderr || ""}` };
}

export function withAssertionsRepo(fn) {
  const dir = mkdtempSync(join(tmpdir(), "assertions-"));
  try {
    const g = (words) => {
      const r = spawnSync("git", words, { cwd: dir, encoding: "utf8" });
      assert.equal(r.status, 0, `git ${words.join(" ")} failed: ${r.stderr}`);
      return r.stdout;
    };
    g(["init", "-q", "-b", "main"]);
    g(["config", "user.email", "test@example.com"]);
    g(["config", "user.name", "Test"]);
    g(["config", "commit.gpgsign", "false"]);
    writeFileSync(join(dir, "covered.test.mjs"), 'import { test } from "node:test";\nimport assert from "node:assert/strict";\ntest("a covered block", () => {\n  assert.equal(1, 1);\n});\n');
    mkdirSync(join(dir, ".github", "scripts"), { recursive: true });
    cpTree(join(ROOT, ".github", "scripts", "assertions-vetted.json"), join(dir, ".github", "scripts", "assertions-vetted.json"));
    cpTree(join(ROOT, ".github", "scripts", "assertions-allowlist.json"), join(dir, ".github", "scripts", "assertions-allowlist.json"));
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "base"]);
    g(["checkout", "-q", "-b", "feature"]);
    return fn(dir, g);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export const change = (dir, g, file, body) => {
  mkdirSync(join(dir, file, ".."), { recursive: true });
  writeFileSync(join(dir, file), body);
  g(["add", "-A"]);
  g(["commit", "-q", "-m", `change ${file}`]);
};
