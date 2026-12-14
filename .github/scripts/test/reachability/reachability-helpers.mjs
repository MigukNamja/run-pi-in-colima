import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cpTree } from "../../../../harness/lib/cptree.mjs";
const ROOT = join(import.meta.dirname, "..", "..", "..", "..");
export const GATE = join(ROOT, ".github", "scripts", "reachability-gate.mjs");
const SCRIPT = join(ROOT, ".github", "scripts", "verify-local.sh");
const FIXTURES = join(ROOT, "harness", "fixtures", "reachability");
export const CHANGE_FIXTURE = join(FIXTURES, "change-check-0.60.1.json");
export const SNAPSHOT_FIXTURE = join(FIXTURES, "recompute-0.60.1.json");
const BASH = spawnSync("bash", ["-c", "command -v bash"], { encoding: "utf8" }).stdout.trim();

const STUB = `#!/usr/bin/env node
const fs = require("fs");
const args = process.argv.slice(2);
if (process.env.RW_LOG) fs.appendFileSync(process.env.RW_LOG, args.join(" ") + "\\n");
if (args[0] === "health" && args[1] === "check") {
  const src = process.env.RW_CHECK_JSON || "";
  if (src === "rc2") {
    process.stderr.write("Could not resolve 'does-not-exist' to a commit. A shallow CI clone needs fetch-depth: 0, or git fetch --deepen\\n");
    process.exit(2);
  }
  if (src === "garbage") {
    process.stdout.write("<html>not json</html>");
    process.exit(0);
  }
  if (src) process.stdout.write(fs.readFileSync(src, "utf8"));
  else process.stdout.write(JSON.stringify({ findings: [] }));
  process.exit(0);
}
if (args[0] === "health") {
  const src = process.env.RW_RECOMPUTE_JSON || "";
  const rc = parseInt(process.env.RW_RECOMPUTE_RC || "0", 10);
  if (src === "garbage") {
    process.stdout.write("{nope");
    process.exit(rc);
  }
  if (src) process.stdout.write(fs.readFileSync(src, "utf8"));
  else process.stdout.write(JSON.stringify({ findings: [] }));
  process.exit(rc);
}
process.stderr.write("unexpected args\\n");
process.exit(3);
`;

export function withReachabilityRepo(fn) {
  const dir = mkdtempSync(join(tmpdir(), "reachability-"));
  const g = (words) => {
    const r = spawnSync("git", words, { cwd: dir, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${words.join(" ")} failed: ${r.stderr}`);
    return r.stdout;
  };
  g(["init", "-q", "-b", "main"]);
  g(["config", "user.email", "test@example.com"]);
  g(["config", "user.name", "Test"]);
  g(["config", "commit.gpgsign", "false"]);
  mkdirSync(join(dir, "vito", "back-end", "src"), { recursive: true });
  mkdirSync(join(dir, "bin"), { recursive: true });
  writeFileSync(join(dir, "vito", "back-end", "src", "cockpit.mjs"), "export const projectRun = (r) => r;\n");
  writeFileSync(join(dir, "bin", "afk-doctor.sh"), "#!/bin/sh\necho doctor\n");
  writeFileSync(join(dir, "README.md"), "docs\n");
  g(["add", "-A"]);
  g(["commit", "-q", "-m", "base"]);
  g(["checkout", "-q", "-b", "feature"]);
  appendFileSync(join(dir, "vito", "back-end", "src", "cockpit.mjs"), "export const extra = 1;\n");
  appendFileSync(join(dir, "bin", "afk-doctor.sh"), "echo more\n");
  g(["commit", "-qam", "touch both production files"]);
  try {
    return fn(dir, g);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function reachabilityStub(dir, env = {}) {
  const stubPath = join(dir, "repowise-stub.cjs");
  writeFileSync(stubPath, STUB);
  chmodSync(stubPath, 0o755);
  return { stubPath, stubEnv: env };
}

export function stubJson(dir, name, body) {
  const path = join(dir, name);
  writeFileSync(path, typeof body === "string" ? body : JSON.stringify(body));
  return path;
}

export function runGate(dir, base, stubPath, stubEnv = {}) {
  const r = spawnSync(process.execPath, [GATE, "--base", base, "--repowise", stubPath], {
    encoding: "utf8",
    cwd: dir,
    env: { ...process.env, ...stubEnv },
  });
  return { status: r.status, stdout: r.stdout || "", stderr: r.stderr || "", out: `${r.stdout || ""}${r.stderr || ""}` };
}

export function runMirror(dir, args, env = {}) {
  mkdirSync(join(dir, ".github", "scripts"), { recursive: true });
  const scriptCopy = join(dir, ".github", "scripts", "mirror-verify-local.sh");
  cpTree(SCRIPT, scriptCopy); cpTree(join(ROOT, ".github", "scripts", "verifylocallib"), join(dir, ".github", "scripts", "verifylocallib"), { recursive: true }); cpTree(join(ROOT, ".github", "scripts", "suite-tmpdir.mjs"), join(dir, ".github", "scripts", "suite-tmpdir.mjs"));
  mkdirSync(join(dir, "bin", "lib", "slice", "tpl"), { recursive: true }); for (const f of ["repowisepin.sh", "slice/tpl/Dockerfile.afk.tpl"]) cpTree(join(ROOT, "bin", "lib", f), join(dir, "bin", "lib", f));
  cpTree(GATE, join(dir, ".github", "scripts", "reachability-gate.mjs"));
  const r = spawnSync(BASH, [scriptCopy, ...args], {
    encoding: "utf8",
    cwd: dir,
    env: { ...process.env, ...env },
  });
  return { status: r.status, stdout: r.stdout || "", stderr: r.stderr || "", out: `${r.stdout || ""}${r.stderr || ""}` };
}
