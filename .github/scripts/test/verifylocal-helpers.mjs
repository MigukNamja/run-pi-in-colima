/**
 * Seam: .github/scripts/test/verifylocal-helpers.mjs — the shared fixtures for the verify-local family:
 * run() drives the real mirror script, withTempRepo() builds a provisioned git repo
 * fixture (the comment-gate tree, the mirror script and its lib/ siblings, the netguard),
 * withFakeRepowise() and minimalPathDir() fake the repowise boundary, PIN is the
 * always-run fixture suite the suite fixtures reference.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cpTree } from "../../../harness/lib/cptree.mjs";

const ROOT = join(import.meta.dirname, "..", "..", "..");
const SCRIPT = join(ROOT, ".github", "scripts", "verify-local.sh");
const STEPS = ["deps", "comments", "secrets", "assertions", "padding", "docscope", "zanityledger", "agentsbudget", "health", "ccn", "filelength", "zanity", "prefixgroup", "depgraph", "reachability", "complexity", "suite", "soft"];
const BASH = spawnSync("bash", ["-c", "command -v bash"], { encoding: "utf8" }).stdout.trim();

function run(args, opts = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith("VERIFY_")) delete env[key];
  Object.assign(env, opts.env || {});
  for (const key of opts.dropEnv || []) delete env[key];
  return capture(spawnSync(BASH, [opts.script || SCRIPT, ...args], { encoding: "utf8", cwd: opts.cwd || ROOT, env }));
}

function capture(r) {
  return { status: r.status, stdout: r.stdout || "", stderr: r.stderr || "", out: `${r.stdout || ""}${r.stderr || ""}` };
}

function withTempRepo(fn) {
  const dir = mkdtempSync(join(tmpdir(), "verifylocal-"));
  const g = (...args) => {
    const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
    return r.stdout;
  };
  g("init", "-q", "-b", "main");
  g("config", "user.email", "test@example.com");
  g("config", "user.name", "Test");
  g("config", "commit.gpgsign", "false");
  mkdirSync(join(dir, "comment-gate", "src", "nocomments"), { recursive: true });
  cpTree(join(ROOT, "comment-gate", "src", "nocomments.mjs"), join(dir, "comment-gate", "src", "nocomments.mjs"));
  cpTree(join(ROOT, "comment-gate", "src", "nocomments"), join(dir, "comment-gate", "src", "nocomments"), { recursive: true });
  mkdirSync(join(dir, ".github", "scripts"), { recursive: true });
  cpTree(SCRIPT, join(dir, ".github", "scripts", "verify-local.sh"));
  mkdirSync(join(dir, "bin", "lib", "slice", "tpl"), { recursive: true });
  cpTree(join(ROOT, "bin", "lib", "repowisepin.sh"), join(dir, "bin", "lib", "repowisepin.sh"));
  cpTree(join(ROOT, "bin", "lib", "slice", "tpl", "Dockerfile.afk.tpl"), join(dir, "bin", "lib", "slice", "tpl", "Dockerfile.afk.tpl"));
  for (const sibling of ["domains.mjs", "suite-guard.mjs", "suite-owner.mjs", "suite-stalldump.cjs", "suite-heartbeat.mjs", "suite-log-verdict.sh", "suite-telemetry.mjs", "deps-satisfied.mjs", "assertions-gate.mjs", "paddinggate.mjs", "docscopegate.mjs", "zanityledger.mjs", "gateverdict.mjs", "agentsbudgetgate.mjs", "agents-budget.json", "assertions-vetted.json", "assertions-allowlist.json"]) {
    cpTree(join(ROOT, ".github", "scripts", sibling), join(dir, ".github", "scripts", sibling));
  }
  writeFileSync(join(dir, ".github", "scripts", "doc-scope.json"), JSON.stringify({ paths: ["AGENTS.md"], adrCitations: 1000000 }));
  writeFileSync(join(dir, "AGENTS.md"), "fixture\n");
  cpTree(join(ROOT, ".github", "scripts", "assertionslib"), join(dir, ".github", "scripts", "assertionslib"), { recursive: true });
  cpTree(join(ROOT, ".github", "scripts", "paddinglib"), join(dir, ".github", "scripts", "paddinglib"), { recursive: true });
  cpTree(join(ROOT, ".github", "scripts", "domainslib"), join(dir, ".github", "scripts", "domainslib"), { recursive: true });
  cpTree(join(ROOT, ".github", "scripts", "verifylocallib"), join(dir, ".github", "scripts", "verifylocallib"), { recursive: true }); cpTree(join(ROOT, ".github", "scripts", "suite-tmpdir.mjs"), join(dir, ".github", "scripts", "suite-tmpdir.mjs"));
  mkdirSync(join(dir, "harness", "lib"), { recursive: true });
  cpTree(join(ROOT, "harness", "lib", "netguard.cjs"), join(dir, "harness", "lib", "netguard.cjs"));
  writeFileSync(join(dir, "app.mjs"), "export const BASE = 1;\n");
  g("add", "-A");
  g("commit", "-q", "-m", "base");
  try {
    return fn(dir, g, join(dir, ".github", "scripts", "verify-local.sh"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const PIN = "import { test } from 'node:test';\ntest('the fixture pin', () => {});\n";

function withFakeRepowise(fn, status = 0, fakeBody = "") {
  const dir = mkdtempSync(join(tmpdir(), "verifylocal-rw-"));
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  const fake = join(bin, "repowise");
  writeFileSync(
    fake,
    `#!/usr/bin/env bash\n${fakeBody || `printf '%s\\n' "$@" >> "$FAKE_RW_LOG"\nexit ${status}`}\n`,
  );
  chmodSync(fake, 0o755);
  const g = (...args) => {
    const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
    return r.stdout;
  };
  g("init", "-q", "-b", "main");
  g("config", "user.email", "test@example.com");
  g("config", "user.name", "Test");
  writeFileSync(join(dir, "base.txt"), "base\n");
  g("add", "-A");
  g("commit", "-q", "-m", "base");
  g("checkout", "-q", "-b", "feature");
  writeFileSync(join(dir, "app.mjs"), "export const BASE = 2;\n");
  g("add", "-A");
  g("commit", "-q", "-m", "the branch change");
  const log = join(dir, "rw-args.log");
  writeFileSync(log, "");
  try {
    return fn(
      dir,
      () => readFileSync(log, "utf8").trim().split("\n").filter(Boolean),
      (extraEnv = {}) =>
        run(["--only", "health"], {
          cwd: dir,
          env: {
            PATH: `${bin}:/usr/bin:/bin`,
            FAKE_RW_LOG: log,
            VERIFY_BASE: "main",
            VERIFY_HEAD: "",
            ...extraEnv,
          },
        }),
      bin,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function minimalPathDir(tools = ["git", "mktemp"]) {
  const bin = mkdtempSync(join(tmpdir(), "verifylocal-minpath-"));
  for (const tool of tools) {
    const found = spawnSync("bash", ["-c", `command -v ${tool}`], { encoding: "utf8" }).stdout.trim();
    assert.ok(found, `the fixture needs ${tool} on the host`);
    symlinkSync(found, join(bin, tool));
  }
  return bin;
}

export {
  ROOT,
  SCRIPT,
  STEPS,
  BASH,
  PIN,
  run,
  withTempRepo,
  withFakeRepowise,
  minimalPathDir,
};