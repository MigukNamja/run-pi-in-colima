/**
 * Seam: the reachability step of the local CI mirror (gates.md row
 * "reachability", #646). `repowise health check` judges code shape only — its
 * change comparison never carries `untested_complexity` — so the step records
 * the comparison's answer, then reads the working-tree analysis for the
 * touched authored production files alone. These tests pin the step's
 * contract against a stubbed repowise and the captured 0.60.1 fixtures: the
 * judged set (touched `.mjs`/`.sh` production files, never test, fixtures,
 * `vito/front-end/` or `.sandcastle/`), the basis words on every finding
 * (`measured` / `estimated — pairing-based reach` / `unverified — capture
 * provenance not established` — only `measured` may support a refusal), the
 * advisory exit (findings never fail), and the fail-closed exits (a failed or
 * unreadable analysis is exit 1; an absent tool is verify-local's SKIP-loudly
 * 3, FAIL under --strict).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cpTree } from "../../../harness/lib/cptree.mjs";
const ROOT = join(import.meta.dirname, "..", "..", "..");
const GATE = join(ROOT, ".github", "scripts", "reachability-gate.mjs");
const SCRIPT = join(ROOT, ".github", "scripts", "verify-local.sh");
const FIXTURES = join(ROOT, "harness", "fixtures", "reachability");
const CHANGE_FIXTURE = join(FIXTURES, "change-check-0.60.1.json");
const SNAPSHOT_FIXTURE = join(FIXTURES, "recompute-0.60.1.json");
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

function withTempRepo(fn) {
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

function makeStub(dir, env = {}) {
  const stubPath = join(dir, "repowise-stub.cjs");
  writeFileSync(stubPath, STUB);
  chmodSync(stubPath, 0o755);
  return { stubPath, stubEnv: env };
}

function stubJson(dir, name, body) {
  const path = join(dir, name);
  writeFileSync(path, typeof body === "string" ? body : JSON.stringify(body));
  return path;
}

function runGate(dir, base, stubPath, stubEnv = {}) {
  const r = spawnSync(process.execPath, [GATE, "--base", base, "--repowise", stubPath], {
    encoding: "utf8",
    cwd: dir,
    env: { ...process.env, ...stubEnv },
  });
  return { status: r.status, stdout: r.stdout || "", stderr: r.stderr || "", out: `${r.stdout || ""}${r.stderr || ""}` };
}

function runMirror(dir, args, env = {}) {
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

test("#646: the judged set is the touched authored production files — repowise never runs when nothing qualifies", () => {
  withTempRepo((dir, g) => {
    g(["checkout", "-q", "main"]);
    g(["commit", "-qam", "docs only", "--allow-empty"]);
    writeFileSync(join(dir, "NOTES.md"), "a doc, not code\n");
    const { stubPath } = makeStub(dir);
    const log = join(dir, "rw-args.log");
    const r = runGate(dir, "main", stubPath, { RW_LOG: log });
    assert.equal(r.status, 0, r.out);
    assert.match(r.stdout, /no authored production \.mjs\/\.sh files touched — nothing to judge/);
    assert.ok(!existsSync(log) || readFileSync(log, "utf8").trim() === "", "repowise must never be invoked on an empty judged set");
  });
});

test("#646: the real 0.60.1 snapshot drives the report — the comparison line, the snapshot line, the basis words, the summary", () => {
  withTempRepo((dir) => {
    const { stubPath, stubEnv } = makeStub(dir, { RW_CHECK_JSON: CHANGE_FIXTURE, RW_RECOMPUTE_JSON: SNAPSHOT_FIXTURE });
    const log = join(dir, "rw-args.log");
    const r = runGate(dir, "main", stubPath, { ...stubEnv, RW_LOG: log });
    assert.equal(r.status, 0, r.out);
    const args = (i) => readFileSync(log, "utf8").trim().split("\n")[i];
    assert.match(args(0), /^health check main\.\.\.HEAD --format json$/);
    assert.match(args(1), /^health --recompute --scope production --format json$/);
    assert.match(r.stdout, /comparison main\.\.\.HEAD — the change gate carries no untested-complexity findings \(it judges code shape only\), snapshot follows/);
    assert.match(r.stdout, /snapshot — no base comparison available, touched files only/);
    assert.match(r.stdout, /vito\/back-end\/src\/cockpit\.mjs:448 projectRun CRAP 31\.6 \[medium\] — estimated — pairing-based reach/);
    assert.match(r.stdout, /bin\/afk-doctor\.sh:\d+ afkdoctor_pin_scan CRAP 42 \[medium\] — unverified — capture provenance not established/);
    assert.match(r.stdout, /2 function\(s\) flagged \(0 measured, 1 estimated, 1 unverified\); only a measured finding may support a refusal/);
  });
});

test("#646: only the touched files are judged — the tool's other findings are out of scope", () => {
  withTempRepo((dir, g) => {
    g(["checkout", "-q", "main"]);
    mkdirSync(join(dir, "lib"), { recursive: true });
    writeFileSync(join(dir, "lib", "new.mjs"), "export const fresh = 1;\n");
    const { stubPath, stubEnv } = makeStub(dir, { RW_CHECK_JSON: CHANGE_FIXTURE, RW_RECOMPUTE_JSON: SNAPSHOT_FIXTURE });
    const r = runGate(dir, "main", stubPath, stubEnv);
    assert.equal(r.status, 0, r.out);
    assert.match(r.stdout, /no untested-complexity findings on the 1 touched production file\(s\)/);
  });
});

test("#646: test paths and excluded trees never enter the judged set", () => {
  withTempRepo((dir, g) => {
    g(["checkout", "-q", "main"]);
    mkdirSync(join(dir, "harness", "fixtures"), { recursive: true }); mkdirSync(join(dir, "test"), { recursive: true });
    mkdirSync(join(dir, "vito", "front-end", "src"), { recursive: true });
    mkdirSync(join(dir, ".sandcastle"), { recursive: true });
    writeFileSync(join(dir, "test", "thing.test.mjs"), "import test from 'node:test';\n");
    writeFileSync(join(dir, "harness", "fixtures", "x.mjs"), "export const x = 1;\n");
    writeFileSync(join(dir, "vito", "front-end", "src", "widget.mjs"), "export const widget = 1;\n");
    writeFileSync(join(dir, ".sandcastle", "tool.mjs"), "export const tool = 1;\n");
    g(["add", "-A"]);
    g(["commit", "-qm", "only excluded paths"]);
    const { stubPath } = makeStub(dir);
    const r = runGate(dir, "main", stubPath);
    assert.equal(r.status, 0, r.out);
    assert.match(r.stdout, /no authored production \.mjs\/\.sh files touched/);
  });
});

test("#646: a measured finding is worded measured — the only basis that may support a refusal", () => {
  withTempRepo((dir) => {
    const { stubPath, stubEnv } = makeStub(dir, {
      RW_RECOMPUTE_JSON: stubJson(dir, "measured.json", {
        findings: [{
          biomarker_type: "untested_complexity",
          severity: "high",
          file_path: "vito/back-end/src/cockpit.mjs",
          function_name: "projectRun",
          health_impact: 12.5,
          details: { crap: 150, ccn: 15, coverage_basis: "measured", coverage_pct: 0, coverage_tier: "none", symbol_line: 448 },
          reason: "measured capture says uncovered",
        }],
      }),
    });
    const r = runGate(dir, "main", stubPath, stubEnv);
    assert.equal(r.status, 0, "advisory — even a measured finding never fails the step");
    assert.match(r.stdout, /vito\/back-end\/src\/cockpit\.mjs:448 projectRun CRAP 150 \[high\] — measured/);
    assert.match(r.stdout, /1 function\(s\) flagged \(1 measured, 0 estimated, 0 unverified\)/);
  });
});

test("#646: a directly-called function is worded estimated — pairing-based reach, never a refusal", () => {
  withTempRepo((dir) => {
    const { stubPath, stubEnv } = makeStub(dir, {
      RW_RECOMPUTE_JSON: stubJson(dir, "direct.json", {
        findings: [{
          biomarker_type: "untested_complexity",
          severity: "medium",
          file_path: "vito/back-end/src/cockpit.mjs",
          function_name: "projectRun",
          details: { crap: 60, ccn: 9, coverage_basis: "estimated", coverage_tier: "direct", symbol_line: 448 },
        }],
      }),
    });
    const r = runGate(dir, "main", stubPath, stubEnv);
    assert.equal(r.status, 0, r.out);
    assert.match(r.stdout, /projectRun CRAP 60 \[medium\] — estimated — pairing-based reach/);
    assert.match(r.stdout, /1 function\(s\) flagged \(0 measured, 1 estimated, 0 unverified\)/);
  });
});

test("#646: an unreadable working-tree analysis fails closed — exit 1", () => {
  withTempRepo((dir) => {
    const { stubPath, stubEnv } = makeStub(dir, { RW_CHECK_JSON: CHANGE_FIXTURE, RW_RECOMPUTE_JSON: "garbage" });
    const r = runGate(dir, "main", stubPath, stubEnv);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /FAIL — the working-tree analysis's JSON could not be read/);
  });
});

test("#646: a failing working-tree analysis fails closed — exit 1", () => {
  withTempRepo((dir) => {
    const { stubPath, stubEnv } = makeStub(dir, { RW_CHECK_JSON: CHANGE_FIXTURE, RW_RECOMPUTE_RC: "1" });
    const r = runGate(dir, "main", stubPath, stubEnv);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /FAIL — the working-tree analysis exited 1/);
  });
});

test("#646: an unresolvable base is recorded and the snapshot still answers — exit 0", () => {
  withTempRepo((dir) => {
    const { stubPath, stubEnv } = makeStub(dir, { RW_CHECK_JSON: "rc2", RW_RECOMPUTE_JSON: SNAPSHOT_FIXTURE });
    const r = runGate(dir, "main", stubPath, stubEnv);
    assert.equal(r.status, 0, r.out);
    assert.match(r.stdout, /comparison main\.\.\.HEAD — could not evaluate \(Could not resolve 'does-not-exist' to a commit[^)]*\), snapshot follows/);
    assert.match(r.stdout, /snapshot — no base comparison available, touched files only/);
    assert.match(r.stdout, /2 function\(s\) flagged/);
  });
});

test("#646: an unreadable comparison output is recorded and the snapshot still answers — exit 0", () => {
  withTempRepo((dir) => {
    const { stubPath, stubEnv } = makeStub(dir, { RW_CHECK_JSON: "garbage", RW_RECOMPUTE_JSON: SNAPSHOT_FIXTURE });
    const r = runGate(dir, "main", stubPath, stubEnv);
    assert.equal(r.status, 0, r.out);
    assert.match(r.stdout, /comparison main\.\.\.HEAD — output unreadable, snapshot follows/);
  });
});

test("#646: if a tool ever carries the biomarker in the comparison, the step reports it", () => {
  withTempRepo((dir) => {
    const { stubPath, stubEnv } = makeStub(dir, {
      RW_CHECK_JSON: stubJson(dir, "future-tool.json", { findings: [{ rule: "untested_complexity", severity: "medium", file_path: "vito/back-end/src/cockpit.mjs" }] }),
      RW_RECOMPUTE_JSON: SNAPSHOT_FIXTURE,
    });
    const r = runGate(dir, "main", stubPath, stubEnv);
    assert.equal(r.status, 0, r.out);
    assert.match(r.stdout, /comparison main\.\.\.HEAD — the change gate carries 1 untested-complexity finding\(s\)/);
  });
});

test("#646: a git failure on the base fails closed — exit 1", () => {
  withTempRepo((dir) => {
    const { stubPath } = makeStub(dir);
    const r = runGate(dir, "no-such-base", stubPath);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /FAIL — cannot read the diff against no-such-base/);
  });
});

test("#646: usage without --repowise is exit 2", () => {
  const r = spawnSync(process.execPath, [GATE, "--base", "main"], { encoding: "utf8" });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /usage/);
});

test("#646: through the mirror the step is advisory and green — PASS reachability", () => {
  withTempRepo((dir) => {
    const { stubPath, stubEnv } = makeStub(dir, { RW_CHECK_JSON: CHANGE_FIXTURE, RW_RECOMPUTE_JSON: SNAPSHOT_FIXTURE });
    const r = runMirror(dir, ["--only", "reachability"], { REPOWISE_BIN: stubPath, VERIFY_BASE: "main", VERIFY_HEAD: "feature", ...stubEnv });
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /PASS reachability/);
    assert.match(r.out, /snapshot — no base comparison available, touched files only/);
  });
});

test("#646: without repowise the mirror skips the step loudly with the install line; --strict turns the skip into a refusal", () => {
  withTempRepo((dir) => {
    const bin = mkdtempSync(join(tmpdir(), "reachability-path-"));
    for (const tool of ["git", "mktemp", "bash", "node"]) {
      const found = spawnSync("bash", ["-c", `command -v ${tool}`], { encoding: "utf8" }).stdout.trim();
      assert.ok(found, `the fixture needs ${tool} on the host`);
      symlinkSync(found, join(bin, tool));
    }
    const home = mkdtempSync(join(tmpdir(), "reachability-home-"));
    try {
      const r = runMirror(dir, ["--only", "reachability"], { PATH: `${bin}:/usr/bin:/bin`, HOME: home, VERIFY_BASE: "main", VERIFY_HEAD: "feature" });
      assert.equal(r.status, 0, `a missing tool must skip (exit 0), got:\n${r.out}`);
      assert.match(r.out, /SKIP reachability — install repowise: uv tool install repowise==[0-9]+\.[0-9]+\.[0-9]+ \(the arm64 parser\.h \+ CPATH recipe is in docs\/architecture\/gates\.md\)/);
      assert.match(r.out, /skipped: reachability/);
      const strict = runMirror(dir, ["--only", "reachability", "--strict"], { PATH: `${bin}:/usr/bin:/bin`, HOME: home, VERIFY_BASE: "main", VERIFY_HEAD: "feature" });
      assert.equal(strict.status, 1, "under --strict a skipped step must fail the run");
      assert.match(strict.out, /FAIL reachability — the step cannot run here: install repowise/);
      assert.match(strict.out, /0 passed, 1 failed, 0 skipped/);
    } finally {
      rmSync(bin, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  });
});
