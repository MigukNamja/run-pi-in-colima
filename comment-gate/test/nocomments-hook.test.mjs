/**
 * Seam: the comment gate's hook wiring end to end — the REAL
 * .githooks/pre-commit against a throwaway repo: marker exemption,
 * block-on-findings, C-quoted paths, and pass-through to the gitleaks exec
 * on a clean index (part of the comment-gate/src/nocomments.mjs spec
 * family).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { TOOL, PKG, ROOT } from "./lib/gate-harness.mjs";
import { carryCommitZanityGate } from "../../.github/scripts/test/gatefixturecarry.mjs";

/** ----- hook e2e ----- */
/**
 * Execute the REAL .githooks/pre-commit against a throwaway repo, with a
 * stub gitleaks (so the hook reaches its exec) and the real node on PATH.
 * Pins the wiring, not just the tool: marker exemption, block-on-findings,
 * and pass-through to the gitleaks exec on a clean index.
 */
function withHookSandbox(fn) {
  const dir = join(tmpdir(), `nocomments-hook-${process.pid}-${Math.random().toString(36).slice(2)}`);
  const g = (args) => {
    const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
    return r.stdout;
  };
  spawnSync("git", ["init", "-q", dir]);
  assert.equal(spawnSync("git", ["rev-parse", "--is-inside-work-tree"], { cwd: dir, encoding: "utf8" }).status, 0,
    "throwaway hook repo did not initialize");
  g(["config", "user.email", "test@example.com"]);
  g(["config", "user.name", "Test"]);
  writeFileSync(join(dir, "base.sh"), "#!/bin/sh\necho base\n");
  g(["add", "-A"]);
  g(["commit", "-q", "-m", "base"]);
  const stub = join(dir, ".stub-bin");
  mkdirSync(join(dir, "comment-gate", "src", "nocomments"), { recursive: true });
  mkdirSync(join(dir, ".github", "scripts"), { recursive: true });
  mkdirSync(stub, { recursive: true });
  copyFileSync(TOOL, join(dir, "comment-gate", "src", "nocomments.mjs"));
  for (const f of readdirSync(PKG)) copyFileSync(join(PKG, f), join(dir, "comment-gate", "src", "nocomments", f));
  copyFileSync(join(ROOT, ".github", "scripts", "humanonlygate.mjs"), join(dir, ".github", "scripts", "humanonlygate.mjs"));
  copyFileSync(join(ROOT, ".github", "scripts", "human-only-paths.json"), join(dir, ".github", "scripts", "human-only-paths.json"));
  copyFileSync(join(ROOT, ".github", "scripts", "dependency-surface.json"), join(dir, ".github", "scripts", "dependency-surface.json"));
  cpSync(join(ROOT, "scanners", "src"), join(dir, "scanners", "src"), { recursive: true });
  writeFileSync(join(stub, "gitleaks"), "#!/bin/sh\nif [ \"$1\" = version ]; then echo stub-gitleaks; exit 0; fi\ntouch \"$PWD/.gitleaks-stub-ran\"\nexit 0\n", { mode: 0o755 });
  carryCommitZanityGate(dir, stub);
  try {
    return fn(dir, g, stub);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function runHook(dir, stub, env) {
  return spawnSync("bash", [join(ROOT, ".githooks", "pre-commit")], {
    cwd: dir,
    encoding: "utf8",
    env: { PATH: `${stub}:${dirname(process.execPath)}:/usr/bin:/bin`, HOME: dir, ...env },
  });
}

test("hook e2e: agentic commit with a banned comment staged is blocked", () => {
  withHookSandbox((dir, g, stub) => {
    writeFileSync(join(dir, "app.sh"), "#!/bin/sh\necho base\necho x # trailing\n");
    g(["add", "app.sh"]);
    const r = runHook(dir, stub, { PI_CODING_AGENT: "1" });
    assert.equal(r.status, 1, `expected block, got:\n${r.stdout}${r.stderr}`);
    assert.match(r.stderr + r.stdout, /nocomments: \d+ comment/, "the findings summary must surface");
    assert.match(r.stderr + r.stdout, /move the text into the commit message/, "the guidance must survive");
    assert.ok(!existsSync(join(dir, ".gitleaks-stub-ran")), "the gitleaks exec must not run past a block");
  });
});

test("hook e2e: agentic commit with a banned comment in a C-quoted path is blocked (#297)", () => {
  withHookSandbox((dir, g, stub) => {
    writeFileSync(join(dir, "評論.sh"), "#!/bin/sh\necho base\necho x # trailing\n");
    g(["add", "評論.sh"]);
    const r = runHook(dir, stub, { PI_CODING_AGENT: "1" });
    assert.equal(r.status, 1, `expected block, got:\n${r.stdout}${r.stderr}`);
    assert.match(r.stderr + r.stdout, /nocomments: \d+ comment/, "the findings summary must surface");
    assert.ok(!existsSync(join(dir, ".gitleaks-stub-ran")), "the gitleaks exec must not run past a block");
  });
});

test("hook e2e: clean staged lines pass through to the gitleaks exec", () => {
  withHookSandbox((dir, g, stub) => {
    writeFileSync(join(dir, "app.sh"), "#!/bin/sh\necho base\necho staged-clean\n");
    g(["add", "app.sh"]);
    const r = runHook(dir, stub, { PI_CODING_AGENT: "1" });
    assert.equal(r.status, 0, `expected pass-through, got:\n${r.stdout}${r.stderr}`);
    assert.ok(existsSync(join(dir, ".gitleaks-stub-ran")), "the exec (stub) must run on a clean index");
  });
});

test("hook e2e: no PI_CODING_AGENT marker runs the zanity pass, then exits before every other gate", () => {
  withHookSandbox((dir, g, stub) => {
    writeFileSync(join(dir, "app.sh"), "#!/bin/sh\necho base\necho x # trailing\n");
    g(["add", "app.sh"]);
    const r = runHook(dir, stub, {}); /** marker absent — manual commit */
    assert.equal(r.status, 0, `a manual commit clears the zanity pass and skips the rest, got:\n${r.stdout}${r.stderr}`);
    assert.ok(!existsSync(join(dir, ".gitleaks-stub-ran")), "no gate below the zanity pass may run for a manual commit");
  });
});

test("hook e2e: a manual commit staging a zanity finding is blocked too", () => {
  withHookSandbox((dir, g, stub) => {
    writeFileSync(join(dir, "app.sh"), "#!/bin/sh\necho base\necho x # trailing\n");
    g(["add", "app.sh"]);
    writeFileSync(join(stub, "zanity"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const r = runHook(dir, stub, {});
    assert.equal(r.status, 1, `a manual commit staging a refused finding must block, got:\n${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /zanity-gate: commit blocked/);
    assert.ok(!existsSync(join(dir, ".gitleaks-stub-ran")), "the block must land before the gitleaks exec");
  });
});

test("hook e2e: gitleaks-missing blocks before the comment gate ever runs (ordering pin)", () => {
  withHookSandbox((dir, g, stub) => {
    writeFileSync(join(dir, "app.sh"), "#!/bin/sh\necho base\necho x # trailing\n");
    g(["add", "app.sh"]);
    const fixtureNode = join(dir, ".node-bin");
    mkdirSync(fixtureNode, { recursive: true });
    symlinkSync(process.execPath, join(fixtureNode, "node"));
    const stubUname = join(dir, ".arch-bin");
    mkdirSync(stubUname, { recursive: true });
    writeFileSync(join(stubUname, "uname"), "#!/bin/sh\necho x86_64\n", { mode: 0o755 });
    const zanityOnly = join(dir, ".zanity-bin");
    mkdirSync(zanityOnly, { recursive: true });
    copyFileSync(join(stub, "zanity"), join(zanityOnly, "zanity"));
    const r = spawnSync("bash", [join(ROOT, ".githooks", "pre-commit")], {
      cwd: dir,
      encoding: "utf8",
      env: { PATH: `${stubUname}:${fixtureNode}:${zanityOnly}:/usr/bin:/bin`, HOME: join(dir, "no-gitleaks-home"), PI_CODING_AGENT: "1" },
    });
    assert.equal(r.status, 1, `expected gitleaks-missing block, got:\n${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /gitleaks is not installed/, "the gitleaks missing-binary branch must fire first");
    assert.ok(!(r.stdout + r.stderr).includes("nocomments:"), "the comment gate must not surface findings in this state");
  });
});
