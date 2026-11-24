import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..", "..", "..", "..", "..");
const TPL_DIR = resolve(ROOT, "bin", "lib", "slice", "tpl");

const HELPER_LINES = [
  "#!/bin/sh",
  "# git-credential-sandcastle — the sandbox git credential.",
  "# Answers `git credential fill` ONLY for github.com, ONLY when",
  "# GH_TOKEN is set: the fine-grained PAT is a github.com credential,",
  "# and a helper that answers every host would hand it to any remote",
  "# a run points at. Empty output = git fails the request",
  "# (GIT_TERMINAL_PROMPT=0 below keeps that a fast failure, never an",
  "# interactive hang inside a non-interactive container).",
  'case "$1" in',
  '  get|fill|"") ;;',
  "  *) exit 0 ;;",
  "esac",
  '[ -n "$GH_TOKEN" ] || exit 0',
  'host="$(sed -n "s/^host=//p" | head -n 1)"',
  '[ "$host" = github.com ] || exit 0',
  'printf "username=x-access-token\\npassword=%s\\n" "$GH_TOKEN"',
];

const REWRITE_VALUES = ["git@github.com:", "git@github.com/", "ssh://git@github.com/", "ssh://git@github.com:22/"];

test("gitcred.sh.tpl carries exactly the helper lines", () => {
  const part = readFileSync(join(TPL_DIR, "gitcred.sh.tpl"), "utf8").replace(/\n$/, "").split("\n");
  assert.deepEqual(part, HELPER_LINES, "gitcred.sh.tpl drifted from HELPER_LINES — update both together");
});

for (const tpl of ["Dockerfile.tpl", "Dockerfile.afk.tpl"]) {
  test(`${tpl} bakes the git credential (helper + rewrites + no-prompt)`, () => {
    const src = readFileSync(join(TPL_DIR, tpl), "utf8");
    assert.ok(src.includes("GITCRED_PRINTF_ARGS"), `${tpl} must render the helper from gitcred.sh.tpl, not inline its lines`);
    assert.ok(src.includes("> /usr/local/bin/git-credential-sandcastle \\"), `${tpl} must install the helper at /usr/local/bin/git-credential-sandcastle`);
    assert.ok(src.includes("git config --system credential.helper sandcastle"), `${tpl} must register the helper system-wide (PATH name lookup)`);
    for (const v of REWRITE_VALUES) {
      assert.ok(src.includes(`url."https://github.com/".insteadOf "${v}"`), `${tpl} must rewrite ${v} to https://github.com/`);
    }
    assert.ok(src.includes("ENV GIT_TERMINAL_PROMPT=0"), `${tpl} must fail a missing/under-scoped PAT instead of prompting a dead terminal`);
    const runIdx = src.indexOf("git-credential-sandcastle");
    const userIdx = src.indexOf("USER ${AGENT_UID");
    assert.ok(runIdx !== -1 && userIdx !== -1 && runIdx < userIdx, `${tpl} credential layer must be root (before the USER switch)`);
  });
}

function run(cmd, opts = {}) {
  return spawnSync(cmd[0], cmd.slice(1), { encoding: "utf8", ...opts });
}

test("the helper answers github.com and stays silent everywhere else (executed matrix)", () => {
  const dir = mkdtempSync(join(tmpdir(), "gitcred-"));
  const helper = join(dir, "git-credential-sandcastle");
  writeFileSync(helper, HELPER_LINES.join("\n") + "\n");
  chmodSync(helper, 0o755);
  try {
    const ask = (host, token = "ghs_testtoken", op = "get") => {
      const env = { ...process.env };
      if (token === null) delete env.GH_TOKEN;
      else env.GH_TOKEN = token;
      return run([helper, op], { input: `protocol=https\nhost=${host}\n\n`, env });
    };

    const ok = ask("github.com");
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(ok.stdout, "username=x-access-token\npassword=ghs_testtoken\n", "the helper must answer github.com with the token as the password");

    for (const host of ["evil.example", "github.com.evil.example", "meta.github.com"]) {
      const rogue = ask(host);
      assert.equal(rogue.status, 0, rogue.stderr);
      assert.equal(rogue.stdout, "", `the helper must stay silent for ${host}`);
    }

    const noToken = ask("github.com", null);
    assert.equal(noToken.status, 0, noToken.stderr);
    assert.equal(noToken.stdout, "", "an unset GH_TOKEN must yield no credential");

    const store = ask("github.com", "ghs_testtoken", "store");
    assert.equal(store.status, 0, store.stderr);
    assert.equal(store.stdout, "", "non-get operations must be no-ops");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the insteadOf keys parse as real git config and rewrite a remote URL offline", () => {
  const dir = mkdtempSync(join(tmpdir(), "gitcred-cfg-"));
  try {
    const cfg = join(dir, "gitconfig");
    for (const v of REWRITE_VALUES) {
      const r = run(["git", "config", "--file", cfg, "--add", `url.https://github.com/.insteadOf`, v]);
      assert.equal(r.status, 0, `git config refused ${v}: ${r.stderr}`);
    }
    const got = run(["git", "config", "--file", cfg, "--get-all", "url.https://github.com/.insteadOf"]);
    assert.equal(got.status, 0, got.stderr);
    assert.deepEqual(got.stdout.trim().split("\n"), REWRITE_VALUES, "the system gitconfig must carry exactly the four rewrites");

    run(["git", "init", "-q", join(dir, "repo")]);
    run(["git", "-C", join(dir, "repo"), "remote", "add", "origin", "git@github.com:owner/repo.git"]);
    const expanded = run(
      ["git", "-C", join(dir, "repo"), "-c", "url.https://github.com/.insteadOf=git@github.com:", "ls-remote", "--get-url", "origin"],
    );
    assert.equal(expanded.status, 0, expanded.stderr);
    assert.equal(expanded.stdout.trim(), "https://github.com/owner/repo.git", "an SSH-shaped origin must resolve to its HTTPS form inside the sandbox");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#264: the deploy-key migration is complete: no deploy-key plumbing left in bin/", () => {
  const r = spawnSync("grep", ["-rn", "--exclude-dir=test", "-E", "dk_[a-z_]+|hostPath: \"\\.sandcastle/ssh\"|deploykey\\.sh", resolve(ROOT, "bin")], { encoding: "utf8" });
  assert.equal(r.stdout, "", `stale deploy-key plumbing found:\n${r.stdout}`);
  assert.ok(!r.status || r.status === 1, `grep failed: ${r.stderr}`);
  const deleted = resolve(ROOT, "bin", "lib", "deploykey.sh");
  assert.ok(!readFileSyncSafe(deleted), "bin/lib/deploykey.sh must be gone");
});

function readFileSyncSafe(p) {
  try {
    return readFileSync(p);
  } catch {
    return null;
  }
}
