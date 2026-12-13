/**
 * Seam: the commit gate's bypass/commit-creation classification — the
 * BYPASSES/CREATES_COMMIT/CHERRY_PICK regexes in
 * .pi/extensions/gitleaks-gate.ts, exercised through a tsx-import harness.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { tsxSkipOption } from "../../harness/lib/tsx-runtime.mjs";

const tsxSkip = tsxSkipOption();

const ROOT = resolve(import.meta.dirname, "..", "..");
const EXTENSION = resolve(ROOT, ".pi", "extensions", "gitleaks-gate.ts");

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


test("every documented marker-stripping env form classifies as a hook bypass", { skip: tsxSkip }, () => {
  const FORMS = [
    "env -uPI_CODING_AGENT git commit -m x",
    "env --unset=PI_CODING_AGENT git commit -m x",
    "env --unset PI_CODING_AGENT git commit -m x",
    "env --ignore-environment git commit -m x",
    "env --ignore-environment FOO=bar git commit -m x",
  ];
  const results = classify(...FORMS);
  for (const cmd of FORMS) {
    assert.equal(results[cmd].bypass, true, `must classify as a bypass: ${cmd}`);
  }
});

test("the pre-existing bypass forms do not regress", { skip: tsxSkip }, () => {
  const EXISTING = [
    "env -u PI_CODING_AGENT git commit -m x",
    "env -i git commit -m x",
    "unset PI_CODING_AGENT && git commit -m x",
    "git commit -n -m x",
    "git commit --no-verify -m x",
    "git commit --no-v -m x",
    "git -c core.hooksPath=/dev/null commit -m x",
    "env -iu PI_CODING_AGENT git commit -m x",
  ];
  const results = classify(...EXISTING);
  for (const cmd of EXISTING) {
    assert.equal(results[cmd].bypass, true, `must still classify as a bypass: ${cmd}`);
  }
});

test("benign env usage next to a commit is NOT flagged (no over-blocking)", { skip: tsxSkip }, () => {
  const BENIGN = [
    "env -u OTHER_VAR git commit -m x",
    "env FOO=bar git commit -m x",
    "env --unset=OTHER_VAR git commit -m x",
    "env -u PI_CODING_AGENT_OTHER git commit -m x",
  ];
  const results = classify(...BENIGN);
  for (const cmd of BENIGN) {
    assert.equal(results[cmd].bypass, false, `must not be flagged as a bypass: ${cmd}`);
  }
});

test("merge/rebase commit-creation is gated: pre-scan classification + --no-verify blocked (#111)", { skip: tsxSkip }, () => {
  const CASES = [
    ["git merge --no-verify origin/main", { bypass: true }],
    ["git rebase --no-verify main", { bypass: true }],
    ["git pull --no-verify", { bypass: true }],
    ["git merge --no-verify-signatures origin/main", { bypass: false }],
    ["git merge origin/main", { createsCommit: true, bypass: false }],
    ["git rebase main", { createsCommit: true, bypass: false }],
    ["git merge --continue", { createsCommit: true }],
    ["git rebase --continue", { createsCommit: true }],
    ["git merge --abort", { createsCommit: false, bypass: false }],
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

test("a bypass command comes back as a block verdict through the handler itself", { skip: tsxSkip }, () => {
  const FORMS = [
    "git commit --no-verify -m x",
    "git -c core.hooksPath=/dev/null commit -m x",
    "env -i git commit -m x",
    "unset PI_CODING_AGENT && git commit -m x",
    "git merge --no-verify origin/main",
  ];
  const script = `
    const m = await import(${JSON.stringify(pathToFileURL(EXTENSION).href)});
    const shim = m.default && typeof m.default === "object" ? m.default : m;
    const entry = typeof shim.default === "function" ? shim.default : shim;
    console.log("ENTRY " + typeof entry);
    if (typeof entry !== "function") process.exit(2);
    let handler;
    entry({ on: (name, fn) => { if (name === "tool_call") handler = fn; } });
    const out = {};
    for (const cmd of process.argv.slice(1)) {
      out[cmd] = await handler({ toolName: "bash", input: { command: cmd } });
    }
    console.log(JSON.stringify(out));
  `;
  const r = spawnSync(
    process.execPath,
    ["--import", "tsx", "--input-type=module", "-e", script, "--", ...FORMS],
    { encoding: "utf8", cwd: ROOT },
  );
  const lines = r.stdout.trim().split("\n");
  const entryType = (lines.find((line) => line.startsWith("ENTRY ")) || "ENTRY none").slice(6);
  assert.equal(
    entryType,
    "function",
    `the tsx harness resolved ${JSON.stringify(entryType)} for the extension's default export, so the handler was never driven and this test proved nothing: ${r.stderr}`,
  );
  assert.equal(r.status, 0, `the handler must answer every bypass, not throw: ${r.stderr}`);
  const verdicts = JSON.parse(lines[lines.length - 1]);
  for (const cmd of FORMS) {
    assert.equal(
      verdicts[cmd] && verdicts[cmd].block,
      true,
      `a bypass must return a block verdict, got ${JSON.stringify(verdicts[cmd])} for: ${cmd}`,
    );
  }
});
