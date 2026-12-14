/**
 * Seam: the comment gate's allowlist (issue #278) — the phase-2 strip's
 * restored load-bearing set, its pins, and the zero-findings residue check
 * on a pristine worktree (part of the comment-gate/src/nocomments.mjs spec
 * family).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { TOOL, ROOT } from "./lib/gate-harness.mjs";

/** ----- allowlist (issue #278): the phase-2 strip's restored load-bearing set ----- */

function readAllowlist(base = ROOT) {
  const candidates = [join(base, "comment-gate", "src", "nocomments", "allowlist.mjs"), join(base, "comment-gate", "src", "nocomments.mjs")];
  const path = candidates.find((p) => existsSync(p));
  assert.ok(path, "the allowlist must live in the package or the entry module");
  const src = readFileSync(path, "utf8");
  const start = src.indexOf("const ALLOWLIST = [");
  assert.ok(start >= 0, "the module must own an ALLOWLIST");
  const end = src.indexOf("\n];", start);
  assert.ok(end > start, "the ALLOWLIST literal must close");
  const rules = new Function(`return ${src.slice(src.indexOf("[", start), end + 2)}`)();
  assert.ok(rules.length >= 76, `allowlist data looks truncated: ${rules.length}`);
  return rules;
}

function readRuleFileLines(rules) {
  const linesByFile = new Map();
  for (const r of rules) {
    if (!linesByFile.has(r.file)) linesByFile.set(r.file, readFileSync(join(ROOT, r.file), "utf8").split("\n"));
  }
  return linesByFile;
}

test("allowlist: header pins match the live leading blocks (sha256-pinned, drift = failure)", () => {
  const rules = readAllowlist().filter((x) => x.kind === "leading-header");
  const linesByFile = readRuleFileLines(rules);
  for (const r of rules) {
    const lines = linesByFile.get(r.file);
    let lead = 0;
    for (const line of lines) {
      const t = line.trim();
      if (t === "" || /^(#|\/\/|\*|\/\*)/.test(t)) lead++;
      else break;
    }
    assert.equal(lead, r.lines, `${r.file}: leading block is ${lead} lines, pin says ${r.lines} — re-pin consciously or restore the block`);
    const sha = createHash("sha256").update(lines.slice(0, lead).join("\n"), "utf8").digest("hex");
    assert.equal(sha, r.sha256, `${r.file}: header pin drifted — restore the pinned block or re-pin deliberately`);
  }
});

test("allowlist: text rules still match a line in their file (staleness pin)", () => {
  const rules = readAllowlist().filter((x) => x.kind === "text");
  const linesByFile = readRuleFileLines(rules);
  for (const r of rules) {
    const hit = linesByFile.get(r.file).some((l) => {
      const n = l.replace(/\s+/g, " ").trim();
      return n === r.text || n.endsWith(r.text);
    });
    assert.ok(hit, `stale allowlist text rule for ${r.file}: ${r.text.slice(0, 60)}`);
  }
});

function pristineWorktree() {
  const dir = mkdtempSync(join(tmpdir(), "nocomments-head-"));
  const r = spawnSync("git", ["clone", "--quiet", "--local", "--no-hardlinks", "--no-checkout", ROOT, dir], { encoding: "utf8" });
  assert.equal(r.status, 0, `clone failed: ${r.stderr}`);
  const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" }).stdout.trim();
  assert.ok(head, "HEAD must resolve");
  const c = spawnSync("git", ["checkout", "--quiet", "--detach", head], { cwd: dir, encoding: "utf8" });
  assert.equal(c.status, 0, `checkout failed: ${c.stderr}`);
  return dir;
}

function dropWorktree(dir) {
  rmSync(dir, { recursive: true, force: true });
}

test("allowlist: the filter drops exactly the listed spans, never whole files", () => {
  const dir = pristineWorktree();
  try {
    const rules = readAllowlist(dir);
    const r = spawnSync(process.execPath, [TOOL, "check", "--all", "--json"], { encoding: "utf8", cwd: dir, maxBuffer: 64 * 1024 * 1024 });
    assert.equal(r.status, 0, "check --all on the committed tree must be clean — any finding is residue the strip missed or an allowlist leak");
    const findings = JSON.parse(r.stdout || "[]");
    assert.deepEqual(
      findings.map((f) => `${f.file}:${f.line}: ${f.text}`),
      [],
      "zero findings outside the allowlist on the committed tree",
    );
    assert.ok(rules.length >= 76, "the allowlist data must survive the strip (it is the restore record)");
  } finally {
    dropWorktree(dir);
  }
});

test("allowlist: fix offers zero removals on the committed tree, pinned content intact", () => {
  const dir = pristineWorktree();
  try {
    const r = spawnSync(process.execPath, [TOOL, "fix", "--dry-run", "--all"], { encoding: "utf8", cwd: dir, maxBuffer: 64 * 1024 * 1024 });
    assert.equal(r.status, 0, `dry-run must succeed on the committed tree:\n${r.stderr.slice(0, 400)}`);
    const lines = r.stdout.split("\n").filter((l) => l.startsWith("would remove ") || l.startsWith("would skip "));
    assert.deepEqual(lines, [], "the committed tree must offer zero removals — allowlisted spans survive in place");
    const skill = readFileSync(join(dir, ".sandcastle", ".pi", "extensions", "skill-tool.ts"), "utf8");
    assert.ok(skill.includes("REPO-OWNED SKILL-TOOL SHIM"), "the skill-tool contract line must survive the strip");
    const herdr = readFileSync(join(dir, ".sandcastle", ".pi", "extensions", "herdr-agent-state.ts"), "utf8").split("\n");
    assert.equal(herdr[5], "// @ts-nocheck", "the @ts-nocheck directive must survive the strip");
    const initRepo = readFileSync(join(dir, "bin", "init-repo.sh"), "utf8").split("\n");
    assert.ok(initRepo.slice(0, 133).some((l) => l.trim().startsWith("#")), "the init-repo pinned header must survive the strip");
  } finally {
    dropWorktree(dir);
  }
});
