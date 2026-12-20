import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, checkIn, withTempRepo } from "./lib/gate-harness.mjs";
import { exclusionReason, resolveLang } from "../src/nocomments/lang.mjs";

const HOOKS = [
  ".githooks/pre-commit",
  ".githooks/pre-push",
  ".githooks/commit-msg",
  ".githooks/pre-merge-commit",
  ".githooks/post-checkout",
  ".githooks/prepare-commit-msg",
];

test("scoping: the git hooks run the gates, so the gate must judge them too", () => {
  for (const hook of [...HOOKS, "bin/lib/gitshim/git"]) {
    assert.equal(resolveLang(hook), "sh", `${hook} is a shell script and must be in scope — a path-only resolver calls an extensionless script unspeakable, which is how the hooks stayed unjudged for the gate's whole life`);
  }
  assert.equal(resolveLang(".gitignore"), null, "a dotfile with no extension is config, not a script");
  assert.equal(resolveLang("notes.md"), null, "an excluded suffix stays excluded");
  assert.equal(resolveLang("app.sh"), "sh", "the extension rule still carries the ordinary case");
});

test("scoping: a tracked script the gate cannot name is a defect, not a silence", () => {
  const files = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8", cwd: ROOT }).split("\0").filter(Boolean);
  const blind = [];
  for (const rel of files) {
    if (resolveLang(rel) !== null || exclusionReason(rel) !== null) continue;
    let head = "";
    try {
      head = readFileSync(join(ROOT, rel)).slice(0, 2).toString("utf8");
    } catch {
      continue;
    }
    if (head === "#!") blind.push(rel);
  }
  assert.deepEqual(
    blind,
    [],
    `a file with a shebang that resolveLang answers null for is scanned by nothing, in every mode: ${blind.join(", ")}. Name it in lang.mjs's SHELL_BY_PATH, or list it in EXCLUDED_PREFIXES/EXCLUDED_SUFFIXES when it is genuinely not code.`,
  );
});

test("scoping: on-commit catches a comment staged into a hook", () => {
  withTempRepo((dir, g) => {
    mkdirSync(join(dir, ".githooks"), { recursive: true });
    writeFileSync(join(dir, ".githooks", "pre-commit"), "#!/usr/bin/env bash\n# a comment in the hook that runs the gate\nexit 0\n");
    g(["add", "-A"]);
    const r = checkIn(dir, ["--staged", "--json"]);
    assert.equal(r.status, 1, `a comment staged into a git hook must block the commit, got:\n${r.stdout}${r.stderr}`);
    const findings = JSON.parse(r.stdout).filter((f) => f.file === ".githooks/pre-commit");
    assert.equal(findings.length, 1, `exactly the hook's comment line is a finding, got ${r.stdout}`);
    assert.equal(findings[0].line, 2);
  });
});

test("scoping: on-push catches a hook comment in the range", () => {
  withTempRepo((dir, g) => {
    const base = g(["rev-parse", "HEAD"]).trim();
    mkdirSync(join(dir, ".githooks"), { recursive: true });
    writeFileSync(join(dir, ".githooks", "pre-push"), "#!/usr/bin/env bash\n# a comment that rides the range through\necho push\n");
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "hook"]);
    const r = checkIn(dir, ["--base", base]);
    assert.equal(r.status, 1, `a hook comment committed on the branch must block the push, got:\n${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /\.githooks\/pre-push:2/);
  });
});

test("scoping: on-edit catches a hook comment in the file it just changed", () => {
  withTempRepo((dir, g) => {
    mkdirSync(join(dir, ".githooks"), { recursive: true });
    writeFileSync(join(dir, ".githooks", "pre-merge-commit"), "#!/usr/bin/env bash\n# a comment the editor should have flagged\nexit 0\n");
    const r = checkIn(dir, ["check", ".githooks/pre-merge-commit"]);
    assert.equal(r.status, 1, `the on-edit layer reads whole files and must flag this, got:\n${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /\.githooks\/pre-merge-commit:2/);
  });
});