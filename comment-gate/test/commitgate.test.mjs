import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { tsxSkipOption } from "../../test/lib/tsx-runtime.mjs";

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

/** ----- pre-scan failure classification (#299) ----- */

function classifyFailure(code, stdout, stderr) {
  const script = `
    const m = await import(${JSON.stringify(pathToFileURL(EXTENSION).href)});
    const [code, stdout, stderr] = JSON.parse(process.argv[1]);
    console.log(JSON.stringify(m.classifyHookFailure(code, stdout, stderr)));
  `;
  const r = spawnSync(
    process.execPath,
    ["--import", "tsx", "--input-type=module", "-e", script, "--", JSON.stringify([code, stdout, stderr])],
    { encoding: "utf8", cwd: ROOT },
  );
  assert.equal(r.status, 0, `harness failed: ${r.stderr}`);
  return JSON.parse(r.stdout.trim().split("\n").pop());
}

const MISSING_GITLEAKS_HOOK_STDERR = [
  "gitleaks-gate: agentic commit blocked — gitleaks is not installed or not usable.",
  "  Install (checksum-verified, pinned v8.30.1, aarch64):",
  "    mkdir -p ~/.local/bin && curl -sSfL -o /tmp/gl.tgz \\",
  "      https://github.com/gitleaks/gitleaks/releases/download/v8.30.1/gitleaks_8.30.1_linux_arm64.tar.gz \\",
  "      && echo 'e4a487ee7ccd7d3a7f7ec08657610aa3606637dab924210b3aee62570fb4b080  /tmp/gl.tgz' | sha256sum -c - \\",
  "      && tar -xzf /tmp/gl.tgz -C ~/.local/bin gitleaks",
  "  Do not bypass this gate; if the finding is a benign fixture, add a",
  "  scoped [[allowlists]] entry to .gitleaks.toml instead.",
].join("\n") + "\n";

const NOCOMMENTS_STDOUT = "app.sh:3: echo x # trailing\n";
const NOCOMMENTS_STDERR =
  "nocomments: 1 comment(s) on checked lines across 1 file(s)\n" +
  "nocomments: move the text into the commit message, GLOSSARY.md, or docs/adr/ and re-stage\n";

const GITLEAKS_FINDING_STDERR =
  "\n    ○\n    │╲\n    │ ○\n    ○ ░\n    ░    gitleaks\n\n" +
  "\x1b[90m5:16AM\x1b[0m \x1b[32mINF\x1b[0m \x1b[1m0 commits scanned.\x1b[0m\n" +
  "\x1b[90m5:16AM\x1b[0m \x1b[32mINF\x1b[0m \x1b[1mscanned ~33 bytes (33 bytes) in 75.7ms\x1b[0m\n" +
  "\x1b[90m5:16AM\x1b[0m \x1b[33mWRN\x1b[0m \x1b[1mleaks found: 1\x1b[0m\n";

test("a missing gitleaks is classified as environment breakage, not a secret-scan failure (#299)", { skip: tsxSkip }, () => {
  const v = classifyFailure(1, "", MISSING_GITLEAKS_HOOK_STDERR);
  assert.equal(v.kind, "missing-gitleaks");
  assert.ok(!v.lead.includes("failed the secret scan"), "the lead must not mislabel the cause");
  assert.match(v.lead, /gitleaks is missing or broken/);
  assert.match(v.headline, /checksum-verified/, "the hook's install instruction is the headline");
  assert.match(v.headline, /e4a487ee7ccd7d3a7f7ec08657610aa3606637dab924210b3aee62570fb4b080/);
  assert.match(v.fix, /checksum-verified instruction above/);
});

test("banned comments get the comment gate's remediation (#299)", { skip: tsxSkip }, () => {
  const v = classifyFailure(1, NOCOMMENTS_STDOUT, NOCOMMENTS_STDERR);
  assert.equal(v.kind, "banned-comments");
  assert.match(v.headline, /app\.sh:3: echo x # trailing/, "the finding lines stay in the headline");
  assert.match(v.headline, /move the text into the commit message/);
  assert.match(v.fix, /strip the banned comment/);
  assert.match(v.fix, /commit message, GLOSSARY\.md, or docs\/adr\//);
  assert.match(v.fix, /pinned allowlist \(comment-gate\/src\/nocomments\.mjs\)/, "kept-form comments restore only via the pinned allowlist");
  assert.ok(!v.fix.includes("[[allowlists]]"), "the secret-scan remediation must not appear");
});

test("an actual secret finding keeps the scoped allowlist advice (#299)", { skip: tsxSkip }, () => {
  const v = classifyFailure(1, "", GITLEAKS_FINDING_STDERR);
  assert.equal(v.kind, "secret");
  assert.match(v.lead, /staged content failed the secret scan/);
  assert.match(v.headline, /leaks found: 1/);
  assert.match(v.fix, /\[\[allowlists\]\] entry to \.gitleaks\.toml/);
});

test("verbose gitleaks reports are classified by their finding fields too", { skip: tsxSkip }, () => {
  const verbose = [
    "Finding:     token: \"REDACTED\"",
    "Secret:      REDACTED",
    "RuleID:      generic-api-key",
    "Entropy:     4.523562",
    "File:        leak.txt",
    "Line:        1",
    "Fingerprint: leak.txt:generic-api-key:1",
  ].join("\n");
  const withSummary = classifyFailure(1, "", verbose + "\n\x1b[33mWRN\x1b[0m \x1b[1mleaks found: 1\x1b[0m\n");
  assert.equal(withSummary.kind, "secret");
  const fieldsOnly = classifyFailure(1, "", verbose);
  assert.equal(fieldsOnly.kind, "secret", "the field markers classify a report even without the WRN summary");
});

test("a missing node reaches the hook's own output as the headline, unlabeled (#299)", { skip: tsxSkip }, () => {
  const v = classifyFailure(1, "", "nocomments-gate: agentic commit blocked — node or comment-gate/src/nocomments.mjs is missing.\n  Install node (>=20) and retry; do not bypass this gate.\n");
  assert.equal(v.kind, "other");
  assert.match(v.lead, /pre-commit hook failed \(exit 1\)/);
  assert.match(v.headline, /node or comment-gate\/src\/nocomments\.mjs is missing/);
  assert.match(v.headline, /Install node \(>=20\) and retry/);
  assert.ok(!v.fix.includes("[[allowlists]]"), "the secret-scan remediation must not appear");
  assert.ok(!v.fix.includes("gitleaks"), "the gitleaks install remediation must not appear");
});

test("gitleaks errors without findings stay unlabeled (no fake secret-scan failure)", { skip: tsxSkip }, () => {
  const configError = classifyFailure(1, "", "\x1b[31mFTL\x1b[0m \x1b[1munable to load gitleaks config, err: While parsing config: toml: expected character =\x1b[0m\n");
  assert.equal(configError.kind, "other");
  assert.match(configError.headline, /unable to load gitleaks config/);
  const zeroLeaks = classifyFailure(44, "", "\x1b[33mWRN\x1b[0m \x1b[1mleaks found: 0\x1b[0m\n");
  assert.equal(zeroLeaks.kind, "other", "zero leaks with a nonzero exit is not a secret finding");
  const silent = classifyFailure(143, "", "");
  assert.equal(silent.kind, "other");
  assert.equal(silent.headline, "");
});

test("classification order mirrors the hook's gate order: comment findings beat scan markers", { skip: tsxSkip }, () => {
  const v = classifyFailure(1, NOCOMMENTS_STDOUT, NOCOMMENTS_STDERR + "\x1b[1mleaks found: 1\x1b[0m\n");
  assert.equal(v.kind, "banned-comments");
});
