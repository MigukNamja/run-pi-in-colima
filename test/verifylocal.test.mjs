/**
 * Seam: the local CI mirror, .github/scripts/verify-local.sh (issue #413 —
 * GitHub Actions is usage-blocked on this private repo, so the workflows'
 * commands need a runnable local equivalent). The orchestrator's one job is to
 * propagate a step's exit code: a passing step must leave the run green and a
 * refusing step must turn it red. These tests pin exactly that against a
 * throwaway git repo, plus the contract that a missing tool skips LOUDLY (its
 * install line, exit 0) instead of passing silently or failing the run.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const SCRIPT = join(ROOT, ".github", "scripts", "verify-local.sh");
const STEPS = ["deps", "comments", "secrets", "assertions", "workflows", "health", "ccn", "filelength", "reachability", "complexity", "suite"];
const BASH = spawnSync("bash", ["-c", "command -v bash"], { encoding: "utf8" }).stdout.trim();

function run(args, opts = {}) {
  const env = { ...process.env, ...(opts.env || {}) };
  for (const key of opts.dropEnv || []) delete env[key];
  const r = spawnSync(BASH, [opts.script || SCRIPT, ...args], {
    encoding: "utf8",
    cwd: opts.cwd || ROOT,
    env,
  });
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
  cpSync(join(ROOT, "comment-gate", "src", "nocomments.mjs"), join(dir, "comment-gate", "src", "nocomments.mjs"));
  cpSync(join(ROOT, "comment-gate", "src", "nocomments"), join(dir, "comment-gate", "src", "nocomments"), { recursive: true });
  mkdirSync(join(dir, ".github", "scripts"), { recursive: true });
  cpSync(SCRIPT, join(dir, ".github", "scripts", "verify-local.sh"));
  for (const sibling of ["domains.mjs", "suite-guard.mjs", "suite-heartbeat.mjs", "suite-log-verdict.sh", "deps-satisfied.mjs", "egress-deny.mjs", "assertions-gate.mjs", "assertions-vetted.json", "assertions-allowlist.json"]) {
    cpSync(join(ROOT, ".github", "scripts", sibling), join(dir, ".github", "scripts", sibling));
  }
  cpSync(join(ROOT, ".github", "scripts", "assertionslib"), join(dir, ".github", "scripts", "assertionslib"), { recursive: true });
  cpSync(join(ROOT, ".github", "scripts", "domainslib"), join(dir, ".github", "scripts", "domainslib"), { recursive: true });
  cpSync(join(ROOT, ".github", "scripts", "egresslib"), join(dir, ".github", "scripts", "egresslib"), { recursive: true });
  cpSync(join(ROOT, ".github", "scripts", "verifylocallib"), join(dir, ".github", "scripts", "verifylocallib"), { recursive: true });
  mkdirSync(join(dir, "test", "lib"), { recursive: true });
  cpSync(join(ROOT, "test", "lib", "netguard.cjs"), join(dir, "test", "lib", "netguard.cjs"));
  writeFileSync(join(dir, "app.mjs"), "export const BASE = 1;\n");
  g("add", "-A");
  g("commit", "-q", "-m", "base");
  try {
    return fn(dir, g, join(dir, ".github", "scripts", "verify-local.sh"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("#413: --list names every step the workflows' local mirror runs, in order", () => {
  const r = run(["--list"]);
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(r.stdout.trim().split("\n"), STEPS);
});

test("#413: an unknown step is refused with the known list, never silently ignored", () => {
  const r = run(["--only", "nope"]);
  assert.equal(r.status, 2, "an unknown step must be a usage error, not a green run");
  assert.match(r.out, /unknown step nope \(known: deps comments secrets assertions workflows health ccn filelength reachability complexity suite\)/);
  const bare = run(["--only"]);
  assert.equal(bare.status, 2, "--only with no name must be refused");
});

test("#413: a clean change leaves the run green — the orchestrator invents no failure", () => {
  withTempRepo((dir, g) => {
    g("checkout", "-q", "-b", "feature");
    writeFileSync(join(dir, "app.mjs"), "export const BASE = 1;\nexport const NEXT = 2;\n");
    g("add", "-A");
    g("commit", "-q", "-m", "a clean change");
    const r = run(["--only", "comments"], { cwd: dir, script: join(dir, ".github", "scripts", "verify-local.sh"), env: { VERIFY_BASE: "main" } });
    assert.equal(r.status, 0, `a comment-free change must pass, got:\n${r.out}`);
    assert.match(r.stdout, /PASS comments/);
    assert.match(r.stdout, /1 passed, 0 failed, 0 skipped/);
  });
});

test("#413: a refusing step turns the run red — the exit code survives the orchestrator", () => {
  withTempRepo((dir, g) => {
    g("checkout", "-q", "-b", "feature");
    writeFileSync(join(dir, "app.mjs"), "export const BASE = 1;\n// banned comment\n");
    g("add", "-A");
    g("commit", "-q", "-m", "a comment");
    const r = run(["--only", "comments"], { cwd: dir, script: join(dir, ".github", "scripts", "verify-local.sh"), env: { VERIFY_BASE: "main" } });
    assert.equal(r.status, 1, `the comment gate's refusal must fail the run, got:\n${r.out}`);
    assert.match(r.stdout, /FAIL comments/);
    assert.match(r.stdout, /1 passed, 0 failed, 1 failed|0 passed, 1 failed, 0 skipped/);
    assert.ok(!/PASS comments/.test(r.stdout), "a refusing step must never be reported as passing");
  });
});

test("#413: a missing tool skips loudly with its install line and does not fail the run", () => {
  const home = mkdtempSync(join(tmpdir(), "verifylocal-home-"));
  const bin = mkdtempSync(join(tmpdir(), "verifylocal-bin-"));
  try {
    for (const tool of ["git", "mktemp", "dirname"]) {
      const found = spawnSync("bash", ["-c", `command -v ${tool}`], { encoding: "utf8" }).stdout.trim();
      if (found) symlinkSync(found, join(bin, tool));
    }
    const r = run(["--only", "workflows"], { env: { PATH: bin, HOME: home } });
    assert.equal(r.status, 0, `a missing actionlint must not fail the run, got:\n${r.out}`);
    assert.match(r.stdout, /SKIP workflows — install actionlint/);
    assert.match(r.stdout, /0 passed, 0 failed, 1 skipped/);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(bin, { recursive: true, force: true });
  }
});

test("#648: the assertions step passes a block that asserts and refuses a block that asserts nothing", () => {
  withTempRepo((dir, g, script) => {
    g("checkout", "-q", "-b", "feature");
    const covered = 'import { test } from "node:test";\nimport assert from "node:assert/strict";\ntest("a covered block", () => {\n  assert.equal(1, 1);\n});\n';
    writeFileSync(join(dir, "clean.test.mjs"), covered);
    g("add", "-A");
    g("commit", "-q", "-m", "a covered block");
    const clean = run(["--only", "assertions"], { cwd: dir, script, env: { VERIFY_BASE: "main" } });
    assert.equal(clean.status, 0, `a block that asserts must pass, got:\n${clean.out}`);
    assert.match(clean.stdout, /PASS assertions/);
    writeFileSync(join(dir, "clean.test.mjs"), `${covered}test("asserts nothing", () => {\n  const x = 1;\n});\n`);
    g("add", "-A");
    g("commit", "-q", "-m", "a block that asserts nothing");
    const red = run(["--only", "assertions"], { cwd: dir, script, env: { VERIFY_BASE: "main" } });
    assert.equal(red.status, 1, `the assertion floor's refusal must fail the run, got:\n${red.out}`);
    assert.match(red.stdout, /FAIL assertions/);
    assert.match(red.stdout, /clean\.test\.mjs:6/);
    assert.match(red.stdout, /asserts nothing/);
    assert.ok(!/PASS assertions/.test(red.stdout), "a refusing step must never be reported as passing");
  });
});

test("#573: the deps step provisions an absent requires path by running its hint, then passes once the path exists", () => {
  withTempRepo((dir, g, script) => {
    writeFileSync(
      join(dir, "domains.json"),
      JSON.stringify({
        version: 1,
        domains: [
          {
            name: "app",
            paths: ["app.mjs"],
            suite: [],
            contracts: [],
            requires: [{ path: "vendor/tool/node_modules", hint: "mkdir -p vendor/tool/node_modules" }],
          },
        ],
      }),
    );
    g("add", "-A");
    g("commit", "-q", "-m", "declare a dependency");
    assert.ok(!existsSync(join(dir, "vendor")), "the fixture starts unprovisioned");
    const r = run(["--only", "deps"], { cwd: dir, script, env: { VERIFY_BASE: "main" } });
    assert.equal(r.status, 0, `the hint must provision the declared path, got:\n${r.out}`);
    assert.match(r.stdout, /provisioning vendor\/tool\/node_modules — mkdir -p vendor\/tool\/node_modules/);
    assert.match(r.stdout, /PASS deps/);
    assert.ok(existsSync(join(dir, "vendor", "tool", "node_modules")), "the hint must have run in the repo root");
    const again = run(["--only", "deps"], { cwd: dir, script, env: { VERIFY_BASE: "main" } });
    assert.equal(again.status, 0, again.out);
    assert.doesNotMatch(again.stdout, /provisioning/, "a present path never re-runs its hint");
  });
});

test("#573: a present requires path never runs its hint, and two domains sharing a hint provision once", () => {
  withTempRepo((dir, g, script) => {
    const hint = `printf 'ran\\n' >> ${JSON.stringify(join(dir, "marks.txt"))} && mkdir -p vendor/one/node_modules`; 
    writeFileSync(
      join(dir, "domains.json"),
      JSON.stringify({
        version: 1,
        domains: [
          { name: "one", paths: ["app.mjs"], suite: [], contracts: [], requires: [{ path: "vendor/one/node_modules", hint }] },
          { name: "two", paths: ["app.mjs"], suite: [], contracts: [], requires: [{ path: "vendor/two/node_modules", hint }] },
        ],
      }),
    );
    g("add", "-A");
    g("commit", "-q", "-m", "declare a shared dependency");
    const r = run(["--only", "deps"], { cwd: dir, script, env: { VERIFY_BASE: "main" } });
    assert.equal(r.status, 0, r.out);
    assert.deepEqual(readFileSync(join(dir, "marks.txt"), "utf8").trim().split("\n"), ["ran"], "the duplicated hint ran once — provisioning is defined exactly once");
    assert.doesNotMatch(r.stdout, /PASS (one|two)/, "the deps step is the orchestrator's, not the domains runner's");
  });
});

test("#600: a requires path served by the image tree passes the deps step without provisioning", () => {
  withTempRepo((dir, g, script) => {
    writeFileSync(join(dir, "lock.txt"), "lock payload\n");
    const marker = join(dir, "served-marker");
    const served = createHash("sha256").update("lock payload\n").digest("hex");
    writeFileSync(marker, `${served}\n`);
    writeFileSync(
      join(dir, "domains.json"),
      JSON.stringify({
        version: 1,
        domains: [
          {
            name: "app",
            paths: ["app.mjs"],
            suite: [],
            contracts: [],
            requires: [{ path: "vendor/tool/node_modules", hint: "mkdir -p vendor/tool/node_modules", servedBy: marker, servedLockfile: "lock.txt" }],
          },
        ],
      }),
    );
    g("add", "-A");
    g("commit", "-q", "-m", "declare a served dependency");
    const r = run(["--only", "deps"], { cwd: dir, script, env: { VERIFY_BASE: "main" } });
    assert.equal(r.status, 0, r.out);
    assert.match(r.stdout, /served by/);
    assert.doesNotMatch(r.stdout, /provisioning vendor\/tool\/node_modules/, "a served path must never be provisioned into the shared tree");
    assert.ok(!existsSync(join(dir, "vendor")), "the hint must not have run");
  });
});

test("#600: a stale served tree refuses the deps step naming both hashes and never provisions", () => {
  withTempRepo((dir, g, script) => {
    writeFileSync(join(dir, "lock.txt"), "lock payload\n");
    const marker = join(dir, "served-marker");
    const baked = createHash("sha256").update("older lock payload\n").digest("hex");
    const current = createHash("sha256").update("lock payload\n").digest("hex");
    writeFileSync(marker, `${baked}\n`);
    writeFileSync(
      join(dir, "domains.json"),
      JSON.stringify({
        version: 1,
        domains: [
          {
            name: "app",
            paths: ["app.mjs"],
            suite: [],
            contracts: [],
            requires: [{ path: "vendor/tool/node_modules", hint: "mkdir -p vendor/tool/node_modules", servedBy: marker, servedLockfile: "lock.txt" }],
          },
        ],
      }),
    );
    g("add", "-A");
    g("commit", "-q", "-m", "declare a stale served dependency");
    const lax = run(["--only", "deps"], { cwd: dir, script, env: { VERIFY_BASE: "main" } });
    assert.equal(lax.status, 0, `a stale served tree must skip loudly, not fail a human's run:\n${lax.out}`);
    assert.match(lax.stdout, new RegExp(baked), "the refusal must name the baked tree's lockfile hash");
    assert.match(lax.stdout, new RegExp(current), "the refusal must name the current lockfile's hash");
    assert.match(lax.stdout, /relaunch the launcher/);
    assert.doesNotMatch(lax.stdout, /provisioning vendor\/tool\/node_modules/, "a stale served tree must never be provisioned in place");
    assert.ok(!existsSync(join(dir, "vendor")), "a stale served tree must never be provisioned in place");
    const strict = run(["--only", "deps", "--strict"], { cwd: dir, script, env: { VERIFY_BASE: "main" } });
    assert.equal(strict.status, 1, "strict must refuse a stale served tree");
    assert.match(strict.out, /FAIL deps/);
  });
});

test("#573: a hint that fails is a loud skip with the anchored install line, and FAIL deps under --strict", () => {
  withTempRepo((dir, g, script) => {
    writeFileSync(
      join(dir, "domains.json"),
      JSON.stringify({
        version: 1,
        domains: [
          {
            name: "app",
            paths: ["app.mjs"],
            suite: [],
            contracts: [],
            requires: [{ path: "vendor/tool/node_modules", hint: "sh -c 'echo the-hint-broke >&2; exit 3'" }],
          },
        ],
      }),
    );
    g("add", "-A");
    g("commit", "-q", "-m", "declare a broken dependency");
    const lax = run(["--only", "deps"], { cwd: dir, script, env: { VERIFY_BASE: "main" } });
    assert.equal(lax.status, 0, `a failed hint must skip loudly, not fail a human's run:\n${lax.out}`);
    assert.match(lax.stdout, /the-hint-broke/, "the hint's own output is the evidence");
    assert.match(lax.stdout, /SKIP deps — install sh -c 'echo the-hint-broke >&2; exit 3'/);
    assert.match(lax.stdout, /0 passed, 0 failed, 1 skipped/);
    const strict = run(["--only", "deps", "--strict"], { cwd: dir, script, env: { VERIFY_BASE: "main" } });
    assert.equal(strict.status, 1, "strict must refuse an unprovisionable tree");
    assert.match(strict.out, /FAIL deps — the step cannot run here: install sh -c 'echo the-hint-broke >&2; exit 3'/);
    assert.ok(!/SKIP deps/.test(strict.out), "strict never reports the step as skipped");
    assert.match(strict.out, /0 passed, 1 failed, 0 skipped/);
  });
});

test("#573: a hint is bounded by VERIFY_DEPS_TIMEOUT_SECS — a wedged install is killed and the step skips loudly", () => {
  withTempRepo((dir, g, script) => {
    writeFileSync(
      join(dir, "domains.json"),
      JSON.stringify({
        version: 1,
        domains: [
          {
            name: "app",
            paths: ["app.mjs"],
            suite: [],
            contracts: [],
            requires: [{ path: "vendor/tool/node_modules", hint: "sleep 30" }],
          },
        ],
      }),
    );
    g("add", "-A");
    g("commit", "-q", "-m", "declare a wedged dependency");
    const r = run(["--only", "deps"], { cwd: dir, script, env: { VERIFY_BASE: "main", VERIFY_DEPS_TIMEOUT_SECS: "1" } });
    assert.equal(r.status, 0, `a killed hint must skip loudly, got:\n${r.out}`);
    assert.match(r.stdout, /provisioning vendor\/tool\/node_modules — exceeded 1s — killed/);
    assert.match(r.stdout, /SKIP deps — install sleep 30/);
  });
});

test("#573: a malformed, hintless, or absent domains.json declares nothing — the deps step passes", () => {
  withTempRepo((dir, g, script) => {
    const bare = run(["--only", "deps"], { cwd: dir, script, env: { VERIFY_BASE: "main" } });
    assert.equal(bare.status, 0, bare.out);
    assert.match(bare.stdout, /PASS deps/);
    writeFileSync(join(dir, "domains.json"), "{ not json at all");
    const malformed = run(["--only", "deps"], { cwd: dir, script, env: { VERIFY_BASE: "main" } });
    assert.equal(malformed.status, 0, `a malformed manifest must not throw out of the deps step:\n${malformed.out}`);
    assert.match(malformed.stdout, /PASS deps/);
    writeFileSync(join(dir, "domains.json"), JSON.stringify({ version: 1, domains: [{ name: "app", paths: ["app.mjs"], suite: [], contracts: [], requires: [{ path: "vendor/tool/node_modules", hint: "" }, {}] }] }));
    const hintless = run(["--only", "deps"], { cwd: dir, script, env: { VERIFY_BASE: "main" } });
    assert.equal(hintless.status, 0, hintless.out);
    assert.match(hintless.stdout, /PASS deps/);
  });
});

test("#573: a missing node skips the deps step loudly with its install line", () => {
  const home = mkdtempSync(join(tmpdir(), "verifylocal-home-"));
  const bin = mkdtempSync(join(tmpdir(), "verifylocal-bin-"));
  try {
    for (const tool of ["git", "mktemp", "dirname"]) {
      const found = spawnSync("bash", ["-c", `command -v ${tool}`], { encoding: "utf8" }).stdout.trim();
      if (found) symlinkSync(found, join(bin, tool));
    }
    const r = run(["--only", "deps"], { env: { PATH: bin, HOME: home } });
    assert.equal(r.status, 0, `a missing node must not fail the run, got:\n${r.out}`);
    assert.match(r.stdout, /SKIP deps — install node /);
    assert.match(r.stdout, /0 passed, 0 failed, 1 skipped/);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(bin, { recursive: true, force: true });
  }
});

test("#470: the workflows step passes flags the pinned actionlint 1.7.7 accepts", () => {
  const home = mkdtempSync(join(tmpdir(), "verifylocal-home-"));
  const bin = join(home, ".local", "bin");
  mkdirSync(bin, { recursive: true });
  const argsFile = join(home, "args.txt");
  writeFileSync(
    join(bin, "actionlint"),
    `#!/bin/sh\nprintf '%s\\n' "$@" > ${JSON.stringify(argsFile)}\nexit 0\n`,
    { mode: 0o755 },
  );
  try {
    const r = run(["--only", "workflows"], { env: { PATH: "/usr/bin:/bin", HOME: home } });
    assert.equal(r.status, 0, `the workflows step must run, got:\n${r.out}`);
    const args = readFileSync(argsFile, "utf8").trim().split("\n");
    assert.ok(!args.some((a) => a.startsWith("-color=never")), `pinned actionlint 1.7.7 reads -color as a boolean: ${args.join(" ")}`);
    assert.ok(args.includes("-color=false"), `-color=false is the form 1.7.7 parses: ${args.join(" ")}`);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("#416: --strict turns a missing tool into a FAILED step — the pre-push gate never skips", () => {
  const home = mkdtempSync(join(tmpdir(), "verifylocal-home-"));
  const bin = mkdtempSync(join(tmpdir(), "verifylocal-bin-"));
  try {
    for (const tool of ["git", "mktemp", "dirname"]) {
      const found = spawnSync("bash", ["-c", `command -v ${tool}`], { encoding: "utf8" }).stdout.trim();
      if (found) symlinkSync(found, join(bin, tool));
    }
    const r = run(["--only", "workflows", "--strict"], { env: { PATH: bin, HOME: home } });
    assert.equal(r.status, 1, `strict must refuse an unverifiable step, got:\n${r.out}`);
    assert.match(r.out, /FAIL workflows — the step cannot run here: install actionlint/);
    assert.ok(!/SKIP workflows/.test(r.out), "strict never reports the step as skipped");
    assert.match(r.out, /0 passed, 1 failed, 0 skipped/);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(bin, { recursive: true, force: true });
  }
});

test("#416: --strict leaves a runnable passing step green, and never invents a failure", () => {
  withTempRepo((dir, g) => {
    g("checkout", "-q", "-b", "feature");
    writeFileSync(join(dir, "app.mjs"), "export const BASE = 1;\nexport const NEXT = 2;\n");
    g("add", "-A");
    g("commit", "-q", "-m", "a clean change");
    const r = run(["--only", "comments", "--strict"], { cwd: dir, script: join(dir, ".github", "scripts", "verify-local.sh"), env: { VERIFY_BASE: "main" } });
    assert.equal(r.status, 0, `a comment-free change must pass under strict too, got:\n${r.out}`);
    assert.match(r.stdout, /PASS comments/);
    assert.match(r.stdout, /1 passed, 0 failed, 0 skipped/);
  });
});

test("#594: a VERIFY_LOG whose directory does not exist is created — a step's sidecar log never fails the run", () => {
  withTempRepo((dir, g, script) => {
    writeFileSync(
      join(dir, "package.json"),
      `${JSON.stringify({ name: "fixture", version: "0.0.0", scripts: { complexity: "node -e \"console.log('# pass 1'); console.log('# fail 0'); console.log('# duration_ms 1')\"" } }, null, 2)}\n`,
    );
    g("add", "-A");
    g("commit", "-q", "-m", "a complexity script");
    g("checkout", "-q", "-b", "feature");
    writeFileSync(join(dir, "app.mjs"), "export const BASE = 1;\nexport const NEXT = 2;\n");
    g("add", "-A");
    g("commit", "-q", "-m", "touch the app");
    const log = join(dir, "absent", "deeper", "verify-local.log");
    const r = run(["--only", "complexity"], { cwd: dir, script, env: { VERIFY_BASE: "main", VERIFY_LOG: log } });
    assert.equal(r.status, 0, `a log path outside the tree must not fail the step, got:\n${r.out}`);
    assert.match(r.stdout, /PASS complexity/);
    assert.doesNotMatch(r.out, /No such file or directory/);
    assert.match(readFileSync(`${log}.complexity`, "utf8"), /# pass 1/, "the step's sidecar log lands where VERIFY_LOG points");
  });
});

test("#413: the script states its own limit — local commands are not independent verification", () => {
  const src = readFileSync(SCRIPT, "utf8");
  const help = readFileSync(join(ROOT, ".github", "scripts", "verifylocallib", "usage.txt"), "utf8");
  assert.match(help, /not independent verification/, "the help must say what this is, so it cannot be mistaken for CI");
  assert.match(src, /macOS divergences need a Mac|macOS divergences/, "the macOS job's purpose must be named where a reader looks");
  for (const step of STEPS) assert.match(src, new RegExp(`${step}\\)`), `step ${step} must have a dispatch arm`);
});

const PIN = "import { test } from 'node:test';\ntest('the fixture pin', () => {});\n";

function scopedRepo(extraEnv = {}, opts = {}) {
  return withTempRepo((dir, g, script) => {
    mkdirSync(join(dir, "other"), { recursive: true });
    writeFileSync(join(dir, "other", "other.mjs"), "export const OTHER = 1;\n");
    mkdirSync(join(dir, "test"), { recursive: true });
    writeFileSync(join(dir, "test", "pin.test.mjs"), PIN);
    writeFileSync(
      join(dir, "domains.json"),
      JSON.stringify(
        {
          version: 1,
          exempt: [],
          globalTriggers: ["domains.json"],
          contractSuites: [{ path: "test/pin.test.mjs", because: "the fixture's always-run cross-domain pin" }],
          domains: [
            {
              name: "app",
              paths: ["app.mjs"],
              suite: [{ command: "node --test \"test/*.test.mjs\"", tap: true, bite: false, rootGlobs: ["test/*.test.mjs"] }],
              requires: [],
              contracts: [],
              contractlessBecause: "the fixture app publishes no contract; this field only satisfies the shape",
            },
            {
              name: "other",
              paths: ["other/"],
              suite: [{ command: "node -e \"process.exit(0)\"", tap: false, bite: false, rootGlobs: [] }],
              requires: [],
              contracts: [],
              contractlessBecause: "the fixture other publishes no contract; this field only satisfies the shape",
            },
          ],
        },
        null,
        2,
      ),
    );
    g("add", "-A");
    g("commit", "-q", "-m", "the domain map");
    g("checkout", "-q", "-b", "feature");
    writeFileSync(join(dir, "app.mjs"), "export const BASE = 2;\n");
    g("add", "-A");
    g("commit", "-q", "-m", "touch the app");
    const log = join(dir, "suite-run.log");
    const scoped = run(["--only", "suite"], { cwd: dir, script, env: { VERIFY_BASE: "main", VERIFY_LOG: log, ...extraEnv } });
    const entryLogs = {
      app: readFileSync(`${log}.app-0.log`, "utf8"),
      contract: readFileSync(`${log}.contract-0.log`, "utf8"),
    };
    const all = opts.all === false ? null : run(["--only", "suite", "--all"], { cwd: dir, script, env: { VERIFY_BASE: "main", VERIFY_LOG: `${log}-all`, ...extraEnv } });
    return { scoped, all, entryLogs };
  });
}

test("#523: the suite step refuses when the map is absent — an unscoped run is never a silent pass", () => {
  withTempRepo((dir, g, script) => {
    g("checkout", "-q", "-b", "feature");
    writeFileSync(join(dir, "app.mjs"), "export const BASE = 2;\n");
    g("add", "-A");
    g("commit", "-q", "-m", "a change");
    const r = run(["--only", "suite"], { cwd: dir, script, env: { VERIFY_BASE: "main" } });
    assert.equal(r.status, 1, `a missing domains.json must fail the suite step, got:\n${r.out}`);
    assert.match(r.out, /FAIL suite/);
    assert.match(r.out, /domains\.json is missing/);
  });
});

test("#523: a touched domain runs its suite, an untouched one is named as skipped, and --all runs every domain", () => {
  const { scoped, all } = scopedRepo();
  assert.equal(scoped.status, 0, `a scoped run must pass, got:\n${scoped.out}`);
  assert.match(scoped.stdout, /PASS suite/);
  assert.match(scoped.stdout, /PASS app/);
  assert.match(scoped.stdout, /SKIP other — untouched by main\.\.\.HEAD/);
  assert.equal(all.status, 0, `--all must pass, got:\n${all.out}`);
  assert.match(all.stdout, /PASS other/);
  assert.match(all.stdout, /2 domain suites passed, 0 failed, 0 could not run/);
});

test("#535: an inherited spec reporter cannot refuse a passing suite — the runner pins TAP for tap entries", () => {
  const { scoped, entryLogs } = scopedRepo({ NODE_OPTIONS: "--test-reporter=spec" }, { all: false });
  assert.equal(scoped.status, 0, `a spec reporter in NODE_OPTIONS must not refuse a passing tree, got:\n${scoped.out}`);
  assert.match(scoped.stdout, /PASS suite/);
  assert.match(scoped.stdout, /PASS app/);
  for (const [name, log] of Object.entries(entryLogs)) {
    assert.equal([...log.matchAll(/^# tests /gm)].length, 1, `the ${name} entry log must carry exactly one TAP summary, got:\n${log}`);
  }
});

test("#535: a spec reporter with a destination is stripped too — a stray destination must not move the TAP out of the log", () => {
  const { scoped, entryLogs } = scopedRepo({ NODE_OPTIONS: "--test-reporter=spec --test-reporter-destination=/dev/null" }, { all: false });
  assert.equal(scoped.status, 0, `a pinned reporter plus a destination must not refuse a passing tree, got:\n${scoped.out}`);
  for (const [name, log] of Object.entries(entryLogs)) {
    assert.equal([...log.matchAll(/^# tests /gm)].length, 1, `the ${name} entry log must carry exactly one TAP summary, got:\n${log}`);
  }
});

test("#535: the split spelling (--test-reporter spec) is stripped as well", () => {
  const { scoped, entryLogs } = scopedRepo({ NODE_OPTIONS: "--test-reporter spec" }, { all: false });
  assert.equal(scoped.status, 0, `the split reporter spelling must not refuse a passing tree, got:\n${scoped.out}`);
  for (const [name, log] of Object.entries(entryLogs)) {
    assert.equal([...log.matchAll(/^# tests /gm)].length, 1, `the ${name} entry log must carry exactly one TAP summary, got:\n${log}`);
  }
});

test("#535: every other NODE_OPTIONS option survives the pin — a quoted skip pattern still reaches the child", () => {
  const { scoped, entryLogs } = scopedRepo({ NODE_OPTIONS: '--test-skip-pattern="the fixture pin"' }, { all: false });
  assert.equal(scoped.status, 0, `the quoted skip pattern must survive the strip untouched and the run must stay green, got:\n${scoped.out}`);
  assert.ok(!/ok 1 - the fixture pin/.test(entryLogs.app), `the quoted skip pattern must reach the child and filter the pin, got:\n${entryLogs.app}`);
  for (const [name, log] of Object.entries(entryLogs)) {
    assert.equal([...log.matchAll(/^# tests /gm)].length, 1, `the ${name} entry log must carry exactly one TAP summary, got:\n${log}`);
  }
});

function withFakeRepowise(fn, status = 0) {
  const dir = mkdtempSync(join(tmpdir(), "verifylocal-rw-"));
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  const fake = join(bin, "repowise");
  writeFileSync(
    fake,
    `#!/usr/bin/env bash\nprintf '%s\\n' "$@" >> "$FAKE_RW_LOG"\nexit ${status}\n`,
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
            ...extraEnv,
          },
        }),
      bin,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("#525: VERIFY_HEAD selects the head rev the health step judges — the AFK boundary pins the staging branch over the merge-base", () => {
  withFakeRepowise((dir, args, runHealth) => {
    const r = runHealth({ VERIFY_HEAD: "feature" });
    assert.equal(r.status, 0, `a green fake repowise must pass the health step, got:\n${r.out}`);
    assert.match(r.stdout, /PASS health/);
    assert.deepEqual(args(), ["health", "check", "main...feature", "--fail-on", "worsened", "--fail-at", "high"]);
  });
});

test("#525: without VERIFY_HEAD the health step judges the working HEAD — the workflow and pre-existing behavior are unchanged", () => {
  withFakeRepowise((dir, args, runHealth) => {
    const r = runHealth();
    assert.equal(r.status, 0, `got:\n${r.out}`);
    assert.deepEqual(args(), ["health", "check", "main...HEAD", "--fail-on", "worsened", "--fail-at", "high"]);
  });
});

test("#525: a red health verdict refuses the run — the boundary's fail-closed path", () => {
  withFakeRepowise(
    (dir, args, runHealth) => {
      const r = runHealth({ VERIFY_HEAD: "feature" });
      assert.equal(r.status, 1, `a red repowise must fail the step, got:\n${r.out}`);
      assert.match(r.out, /FAIL health/);
      assert.match(r.out, /0 passed, 1 failed, 0 skipped/);
    },
    1,
  );
});

function minimalPathDir() {
  const bin = mkdtempSync(join(tmpdir(), "verifylocal-minpath-"));
  for (const tool of ["git", "mktemp"]) {
    const found = spawnSync("bash", ["-c", `command -v ${tool}`], { encoding: "utf8" }).stdout.trim();
    assert.ok(found, `the fixture needs ${tool} on the host`);
    symlinkSync(found, join(bin, tool));
  }
  return bin;
}

test("#525, #536: a missing repowise skips the health step loudly with its install line — missing means missing on any host", () => {
  withTempRepo((dir, g, script) => {
    const home = mkdtempSync(join(tmpdir(), "verifylocal-emptyhome-"));
    const scratch = minimalPathDir();
    try {
      const r = run(["--only", "health"], {
        cwd: dir,
        script,
        env: { PATH: scratch, HOME: home, VERIFY_BASE: "main", VERIFY_HEAD: "feature" },
      });
      assert.equal(r.status, 0, `a missing tool must skip (exit 0), got:\n${r.out}`);
      assert.match(r.out, /SKIP health — install repowise: uv tool install repowise==0\.60\.1 \(ADR-0032 pins the version and carries the arm64 parser\.h \+ CPATH recipe\)/);
      assert.match(r.out, /skipped: health/);
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});

test("#536: a set-but-missing REPOWISE_BIN is authoritative — the search is never consulted and no repowise runs", () => {
  withFakeRepowise((dir, args, runHealth, bin) => {
    const missing = join(dir, "no-such-repowise");
    const r = runHealth({ REPOWISE_BIN: missing, VERIFY_HEAD: "feature" });
    assert.equal(r.status, 0, `a broken override must skip (exit 0), got:\n${r.out}`);
    assert.match(r.out, /SKIP health — install repowise/);
    assert.deepEqual(args(), [], "the fake on PATH must never run once REPOWISE_BIN is set");
    const strict = run(["--only", "health", "--strict"], {
      cwd: dir,
      env: { PATH: `${bin}:/usr/bin:/bin`, REPOWISE_BIN: missing, VERIFY_BASE: "main", VERIFY_HEAD: "feature" },
    });
    assert.equal(strict.status, 1, `strict must fail a step whose tool is genuinely absent, got:\n${strict.out}`);
    assert.match(strict.out, /FAIL health — the step cannot run here: install repowise/);
    assert.match(strict.out, /0 passed, 1 failed, 0 skipped/);
  });
});

test("#536: an executable REPOWISE_BIN replaces the search — PATH and the pinned venv are never consulted", () => {
  withFakeRepowise(
    (dir, args, runHealth) => {
      const venvLog = join(dir, "venv-args.log");
      writeFileSync(venvLog, "");
      const home = mkdtempSync(join(tmpdir(), "verifylocal-venvhome-"));
      const venvBin = join(home, ".local", "repowise-venv", "bin");
      mkdirSync(venvBin, { recursive: true });
      writeFileSync(
        join(venvBin, "repowise"),
        `#!${BASH}\nprintf '%s\\n' "$@" >> ${JSON.stringify(venvLog)}\nexit 0\n`,
        { mode: 0o755 },
      );
      const green = join(dir, "green-repowise");
      writeFileSync(
        green,
        `#!${BASH}\nprintf '%s\\n' "$@" >> "$FAKE_RW_LOG"\nexit 0\n`,
        { mode: 0o755 },
      );
      try {
        const r = runHealth({ REPOWISE_BIN: green, HOME: home, VERIFY_HEAD: "feature" });
        assert.equal(r.status, 0, `the override must run the health step, got:\n${r.out}`);
        assert.match(r.stdout, /PASS health/);
        assert.deepEqual(args(), ["health", "check", "main...feature", "--fail-on", "worsened", "--fail-at", "high"]);
        assert.equal(readFileSync(venvLog, "utf8"), "", "the pinned-venv candidate must not run once REPOWISE_BIN is set");
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    },
    1,
  );
});

test("#536: the pinned-venv fallback runs a repowise at $HOME/.local/repowise-venv/bin when PATH has none", () => {
  withFakeRepowise((dir, args, runHealth) => {
    const home = mkdtempSync(join(tmpdir(), "verifylocal-venvhome-"));
    const venvBin = join(home, ".local", "repowise-venv", "bin");
    mkdirSync(venvBin, { recursive: true });
    writeFileSync(
      join(venvBin, "repowise"),
      `#!${BASH}\nprintf '%s\\n' "$@" >> "$FAKE_RW_LOG"\nexit 0\n`,
      { mode: 0o755 },
    );
    const scratch = minimalPathDir();
    try {
      const r = runHealth({ PATH: scratch, HOME: home, VERIFY_HEAD: "feature" });
      assert.equal(r.status, 0, `the venv fallback must run the health step, got:\n${r.out}`);
      assert.match(r.stdout, /PASS health/);
      assert.deepEqual(args(), ["health", "check", "main...feature", "--fail-on", "worsened", "--fail-at", "high"]);
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});

function withFakeBashReport(version, fn) {
  const bin = mkdtempSync(join(tmpdir(), "verifylocal-fakebash-"));
  const realBash = spawnSync("bash", ["-c", "command -v bash"], { encoding: "utf8" }).stdout.trim();
  const fake = join(bin, "bash");
  writeFileSync(
    fake,
    `#!/bin/sh\ncase "$*" in *BASH_VERSINFO*) printf '%s' '${version}'; exit 0 ;; esac\nexec ${JSON.stringify(realBash)} "$@"\n`,
    { mode: 0o755 },
  );
  try {
    return fn(fake, bin);
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
}

function suiteRepoRun(extraEnv, args = ["--only", "suite"]) {
  return withTempRepo((dir, g, script) => {
    mkdirSync(join(dir, "test"), { recursive: true });
    writeFileSync(join(dir, "test", "pin.test.mjs"), PIN);
    writeFileSync(
      join(dir, "domains.json"),
      JSON.stringify(
        {
          version: 1,
          exempt: [],
          globalTriggers: ["domains.json"],
          contractSuites: [{ path: "test/pin.test.mjs", because: "the fixture's always-run cross-domain pin" }],
          domains: [
            {
              name: "app",
              paths: ["app.txt"],
              suite: [{ command: "node --test \"test/*.test.mjs\"", tap: true, bite: false, rootGlobs: ["test/*.test.mjs"] }],
              requires: [],
              contracts: [],
              contractlessBecause: "the fixture app publishes no contract; this field only satisfies the shape",
            },
          ],
        },
        null,
        2,
      ),
    );
    g("add", "-A");
    g("commit", "-q", "-m", "the suite fixture");
    g("checkout", "-q", "-b", "feature");
    writeFileSync(join(dir, "app.txt"), "change\n");
    g("add", "-A");
    g("commit", "-q", "-m", "touch the app");
    return run(args, { cwd: dir, script, env: { VERIFY_BASE: "main", ...extraEnv } });
  });
}

test("#559: a suite host whose bash reports 3.2 skips loudly with the install line, never a silent green", () => {
  withFakeBashReport("3.2.57", (fake, bin) => {
    const r = suiteRepoRun({ VERIFY_SUITE_BASH: fake, PATH: `${bin}:${process.env.PATH}` });
    assert.equal(r.status, 0, `a missing tool must skip, got:\n${r.out}`);
    assert.match(r.out, /install bash 4\.2\+: brew install bash \(macOS ships 3\.2 at \/bin\/bash; the tracer needs BASH_XTRACEFD\)/);
    assert.match(r.out, /SKIP suite — .*bash 4\.2\+/);
    assert.match(r.out, /0 passed, 0 failed, 1 skipped/);
  });
});

test("#559: --strict turns the bash 3.2 suite host into a FAILED step naming the install line", () => {
  withFakeBashReport("3.2.57", (fake, bin) => {
    const r = suiteRepoRun({ VERIFY_SUITE_BASH: fake, PATH: `${bin}:${process.env.PATH}` }, ["--only", "suite", "--strict"]);
    assert.equal(r.status, 1, `strict must refuse an untestable suite, got:\n${r.out}`);
    assert.match(r.out, /FAIL suite — the step cannot run here: .*bash 4\.2\+/);
    assert.match(r.out, /brew install bash/);
    assert.ok(!/SKIP suite/.test(r.out), "strict never reports the step as skipped");
    assert.match(r.out, /0 passed, 1 failed, 0 skipped/);
  });
});

test("#559: a suite host whose bash reports 5.2 runs the suite to green", () => {
  withFakeBashReport("5.2.15", (fake, bin) => {
    const r = suiteRepoRun({ VERIFY_SUITE_BASH: fake, PATH: `${bin}:${process.env.PATH}` });
    assert.equal(r.status, 0, `a qualifying bash must run the suite, got:\n${r.out}`);
    assert.match(r.stdout, /PASS suite/);
    assert.match(r.out, /PASS app/);
    assert.match(r.out, /1 passed, 0 failed, 0 skipped/);
  });
});

test("#568: a failing hint under the active egress deny names the deny beside the install line — the refusal names the mechanism", () => {
  withTempRepo((dir, g, script) => {
    writeFileSync(
      join(dir, "domains.json"),
      JSON.stringify({
        version: 1,
        domains: [
          { name: "app", paths: ["app.mjs"], suite: [], contracts: [], requires: [{ path: "vendor/tool/node_modules", hint: "exit 7" }] },
        ],
      }),
    );
    g("add", "-A");
    g("commit", "-q", "-m", "declare a dependency that cannot provision");
    const denied = run(["--only", "deps", "--strict"], { cwd: dir, script, env: { VERIFY_BASE: "main", RPI_EGRESS_DENIED_NS: "docker" } });
    assert.equal(denied.status, 1, denied.out);
    assert.match(denied.stdout, /FAIL deps — the step cannot run here: install exit 7/);
    assert.match(denied.stdout, /the egress deny is active \(docker\)/);
    assert.match(denied.stdout, /provisioning cannot download inside the denied phase; run the install outside the denied phase, then re-run the gate/);
    const open = run(["--only", "deps", "--strict"], { cwd: dir, script, env: { VERIFY_BASE: "main" }, dropEnv: ["RPI_EGRESS_DENIED_NS"] });
    assert.equal(open.status, 1, open.out);
    assert.doesNotMatch(open.stdout, /egress deny is active/, "without the marker the install line stands alone — the fixture drops the marker rather than inheriting the one an active deny wrap forces into the whole suite (#613)");
  });
});
