// Seam: the agent commit gate's bypass classification (.pi/extensions/
// gitleaks-gate.ts). The docs (AGENTS.md) promise the extension blocks the
// common bypasses, including `env -u` marker stripping — but the detection
// patterns only caught the whitespace-separated spelling (#110): the
// attached form (env -uPI_CODING_AGENT), the long option (--unset=NAME,
// both =-attached and spaced) and the long --ignore-environment spelling
// all slipped past every local layer, reaching the hook's manual-exempt
// path with the marker stripped.
//
// Executed, not grepped: the test loads the REAL extension module (tsx
// erases its type-only import, so the pi dependency never resolves at
// runtime) and evaluates its REAL exported classification lists. The
// module keeps only its default factory for pi; the named exports exist
// for this suite.
//
// Scope note: the gate's matching is deliberately broad — a command that
// merely MENTIONS a strip form (e.g. `echo env -u PI_CODING_AGENT`) is
// flagged without requiring a following git word, matching the existing
// -u/unset patterns' posture (the -i pattern is the one exception, kept
// as-is). This suite pins classification only, not that philosophy.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { tsxSkipOption } from "./lib/tsx-runtime.mjs";

// #191: every test here classifies through a tsx child — when the tsx/esbuild
// runtime can't run in this environment (platform binary missing, worktree
// without node_modules), the tests SKIP with a named reason instead of
// failing as assertion noise. Computed once per process by the shared probe.
const tsxSkip = tsxSkipOption();

const ROOT = resolve(import.meta.dirname, "..");
const EXTENSION = resolve(ROOT, ".pi", "extensions", "gitleaks-gate.ts");

// One subprocess per test imports the real module once and classifies the
// test's whole command list in a single pass.
function classify(...commands) {
  const script = `
    const m = await import(${JSON.stringify(pathToFileURL(EXTENSION).href)});
    const commands = process.argv.slice(1);
    const out = {};
    for (const cmd of commands) {
      out[cmd] = {
        bypass: m.BYPASSES.some((re) => re.test(cmd)),
        createsCommit: m.CREATES_COMMIT.some((re) => re.test(cmd)),
        cherryPick: m.CHERRY_PICK.test(cmd),
      };
    }
    console.log(JSON.stringify(out));
  `;
  const r = spawnSync(
    process.execPath,
    ["--import", "tsx", "--input-type=module", "-e", script, "--", ...commands],
    { encoding: "utf8", cwd: ROOT },
  );
  assert.equal(r.status, 0, `harness failed: ${r.stderr}`);
  const parsed = JSON.parse(r.stdout.trim().split("\n").pop());
  for (const cmd of commands) {
    assert.ok(cmd in parsed, `harness returned no classification for: ${cmd}`);
  }
  return parsed;
}

// --- #110: the three documented marker-stripping forms must be bypasses ----

test("every documented marker-stripping env form classifies as a hook bypass", { skip: tsxSkip }, () => {
  const FORMS = [
    "env -uPI_CODING_AGENT git commit -m x", // attached short option — no whitespace
    "env --unset=PI_CODING_AGENT git commit -m x", // long option, =-attached argument
    "env --unset PI_CODING_AGENT git commit -m x", // long option, spaced argument
    "env --ignore-environment git commit -m x", // long spelling of -i
    "env --ignore-environment FOO=bar git commit -m x", // …with env vars still set
  ];
  const results = classify(...FORMS);
  for (const cmd of FORMS) {
    assert.equal(results[cmd].bypass, true, `must classify as a bypass: ${cmd}`);
  }
});

test("the pre-existing bypass forms do not regress", { skip: tsxSkip }, () => {
  const EXISTING = [
    "env -u PI_CODING_AGENT git commit -m x", // spaced short option (already caught)
    "env -i git commit -m x", // whole-environment strip (already caught)
    "unset PI_CODING_AGENT && git commit -m x", // unset (already caught)
    "git commit -n -m x", // --no-verify short spelling
    "git commit --no-verify -m x",
    "git commit --no-v -m x", // git long-option abbreviation
    "git -c core.hooksPath=/dev/null commit -m x",
    "env -iu PI_CODING_AGENT git commit -m x", // combined short cluster, -u last
  ];
  const results = classify(...EXISTING);
  for (const cmd of EXISTING) {
    assert.equal(results[cmd].bypass, true, `must still classify as a bypass: ${cmd}`);
  }
});

test("benign env usage next to a commit is NOT flagged (no over-blocking)", { skip: tsxSkip }, () => {
  const BENIGN = [
    "env -u OTHER_VAR git commit -m x", // strips a different variable
    "env FOO=bar git commit -m x", // sets a variable, strips nothing
    "env --unset=OTHER_VAR git commit -m x",
    "env -u PI_CODING_AGENT_OTHER git commit -m x", // name is not the marker
  ];
  const results = classify(...BENIGN);
  for (const cmd of BENIGN) {
    assert.equal(results[cmd].bypass, false, `must not be flagged as a bypass: ${cmd}`);
  }
});

test("merge/rebase commit-creation is gated: pre-scan classification + --no-verify blocked (#111)", { skip: tsxSkip }, () => {
  const CASES = [
    // [command, expected classification]
    ["git merge --no-verify origin/main", { bypass: true }], // skips pre-merge-commit
    ["git rebase --no-verify main", { bypass: true }], // skips pre-rebase
    ["git pull --no-verify", { bypass: true }], // forwards --no-verify to the merge
    ["git merge --no-verify-signatures origin/main", { bypass: false }], // GPG check, not hooks — must not false-positive
    ["git merge origin/main", { createsCommit: true, bypass: false }], // gated: hooks run + pre-scan
    ["git rebase main", { createsCommit: true, bypass: false }], // gated: pre-scan (rebase fires no commit hooks)
    ["git merge --continue", { createsCommit: true }], // existing classification — no regression
    ["git rebase --continue", { createsCommit: true }],
    ["git merge --abort", { createsCommit: false, bypass: false }], // no commit — must not be gated
    ["git rebase --abort", { createsCommit: false, bypass: false }],
    ["git rebase --quit", { createsCommit: false, bypass: false }],
  ];
  const results = classify(...CASES.map(([cmd]) => cmd));
  for (const [cmd, expected] of CASES) {
    for (const [k, v] of Object.entries(expected)) {
      assert.equal(results[cmd][k], v, `${k} for: ${cmd}`);
    }
  }
});

test("plain and amend commits stay commit-classified without being bypasses", { skip: tsxSkip }, () => {
  const COMMITS = ["git commit -m x", "git commit --amend -m x"];
  const results = classify(...COMMITS);
  for (const cmd of COMMITS) {
    assert.equal(results[cmd].createsCommit, true, `must stay commit-creating (gated, scanned): ${cmd}`);
    assert.equal(results[cmd].bypass, false, `must not be a bypass (it goes through the hooks): ${cmd}`);
  }
});

test("non-commit commands touch neither list", { skip: tsxSkip }, () => {
  const MISC = ["git status", "git config user.email", "ls -la"];
  const results = classify(...MISC);
  for (const cmd of MISC) {
    assert.equal(results[cmd].createsCommit, false, `must not be commit-creating: ${cmd}`);
    assert.equal(results[cmd].bypass, false, `must not be a bypass: ${cmd}`);
  }
});
