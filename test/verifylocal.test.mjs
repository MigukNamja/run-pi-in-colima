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
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const SCRIPT = join(ROOT, ".github", "scripts", "verify-local.sh");
const STEPS = ["comments", "secrets", "workflows", "health", "complexity", "suite"];
const BASH = spawnSync("bash", ["-c", "command -v bash"], { encoding: "utf8" }).stdout.trim();

function run(args, opts = {}) {
  const r = spawnSync(BASH, [opts.script || SCRIPT, ...args], {
    encoding: "utf8",
    cwd: opts.cwd || ROOT,
    env: { ...process.env, ...(opts.env || {}) },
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
  for (const sibling of ["domains.mjs", "suite-log-verdict.sh"]) {
    cpSync(join(ROOT, ".github", "scripts", sibling), join(dir, ".github", "scripts", sibling));
  }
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
  assert.match(r.out, /unknown step nope \(known: comments secrets workflows health complexity suite\)/);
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

test("#413: the script states its own limit — local commands are not independent verification", () => {
  const src = readFileSync(SCRIPT, "utf8");
  assert.match(src, /not independent verification/, "the help must say what this is, so it cannot be mistaken for CI");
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

test("#525: a missing repowise skips the health step loudly with its install line — the skip is never a silent pass", () => {
  withFakeRepowise((dir, args, runHealth) => {
    const r = run(["--only", "health"], {
      cwd: dir,
      env: { PATH: "/usr/bin:/bin", VERIFY_BASE: "main", VERIFY_HEAD: "feature" },
    });
    assert.equal(r.status, 0, `a missing tool must skip (exit 0), got:\n${r.out}`);
    assert.match(r.out, /SKIP health — install repowise: uv tool install repowise==0\.60\.1 \(ADR-0032 pins the version\)/);
    assert.match(r.out, /skipped: health/);
    assert.deepEqual(args(), [], "no repowise on PATH means no repowise call was made");
  });
});
