// Seam: the sandbox's git credential (ADR-0012) — the repo-scoped fine-grained
// PAT (GH_TOKEN) over HTTPS, baked into BOTH images at build time. Supersedes
// ADR-0008's deploy-key asset set (bin/lib/deploykey.sh, deleted): no SSH key
// ships in the sandbox, and provisioning no longer probes ssh at all.
//
// What this pins:
//   - the helper script (git-credential-sandcastle) is written by BOTH
//     Dockerfile templates, byte-line-for-byte, from one canonical source here;
//   - the helper's behaviour, executed: github.com answered (exactly one
//     username/password pair), every other host silent, no GH_TOKEN silent,
//     non-get operations silent;
//   - the SSH→HTTPS insteadOf rewrites are real git config keys (parsed with
//     a real `git config --file`, four values) and actually rewrite a remote
//     URL offline (git ls-remote --get-url, no network);
//   - the migration is complete: no dk_* symbols anywhere in bin/, no runner
//     mounts .sandcastle/ssh, no launcher sources the deleted module.
//
// Misses: the in-container end-to-end push (needs docker + a real PAT) —
// bin/afk.sh's smoke test probes the helper matrix inside the built image,
// which is the integration gate this offline suite cannot replace.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const TPL_DIR = resolve(ROOT, "bin", "lib", "tpl");

// The canonical helper, line-for-line what the Dockerfile printf writes.
// Any edit must land here AND in both templates in the same commit (the
// includes below fail loudly on drift).
const HELPER_LINES = [
  "#!/bin/sh",
  "# git-credential-sandcastle — the sandbox git credential (ADR-0012).",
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

// The insteadOf rewrites, exactly as the Dockerfiles configure them.
const REWRITE_VALUES = ["git@github.com:", "git@github.com/", "ssh://git@github.com/", "ssh://git@github.com:22/"];

for (const tpl of ["Dockerfile.tpl", "Dockerfile.afk.tpl"]) {
  test(`${tpl} bakes the ADR-0012 git credential (helper + rewrites + no-prompt)`, () => {
    const src = readFileSync(join(TPL_DIR, tpl), "utf8");
    for (const line of HELPER_LINES) {
      assert.ok(src.includes(`'${line}'`), `${tpl} must write the helper line verbatim: ${line}`);
    }
    assert.ok(src.includes("> /usr/local/bin/git-credential-sandcastle \\"), `${tpl} must install the helper at /usr/local/bin/git-credential-sandcastle`);
    assert.ok(src.includes("git config --system credential.helper sandcastle"), `${tpl} must register the helper system-wide (PATH name lookup)`);
    for (const v of REWRITE_VALUES) {
      assert.ok(src.includes(`url."https://github.com/".insteadOf "${v}"`), `${tpl} must rewrite ${v} to https://github.com/`);
    }
    assert.ok(src.includes("ENV GIT_TERMINAL_PROMPT=0"), `${tpl} must fail a missing/under-scoped PAT instead of prompting a dead terminal`);
    // Layer discipline: the credential RUN needs root (writes /etc/gitconfig)
    // and needs git — it must sit before the first USER switch.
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
      // The unset case must STRIP an inherited GH_TOKEN from the environment
      // (a dev shell or CI runner may carry a real one — the helper must see
      // none, not the ambient value).
      const env = { ...process.env };
      if (token === null) delete env.GH_TOKEN;
      else env.GH_TOKEN = token;
      return run([helper, op], { input: `protocol=https\nhost=${host}\n\n`, env });
    };

    // github.com: exactly one username/password pair, token as the password.
    const ok = ask("github.com");
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(ok.stdout, "username=x-access-token\npassword=ghs_testtoken\n", "the helper must answer github.com with the token as the password");

    // Any other host: silent — the token must never leave for a rogue remote.
    for (const host of ["evil.example", "github.com.evil.example", "meta.github.com"]) {
      const rogue = ask(host);
      assert.equal(rogue.status, 0, rogue.stderr);
      assert.equal(rogue.stdout, "", `the helper must stay silent for ${host}`);
    }

    // No token: silent (git fails the request fast instead of sending an
    // empty password and retrying with confusing output).
    const noToken = ask("github.com", null);
    assert.equal(noToken.status, 0, noToken.stderr);
    assert.equal(noToken.stdout, "", "an unset GH_TOKEN must yield no credential");

    // store/erase: silent (nothing to persist — the token lives in the env).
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
    // 1. The four rewrite values parse under the url.<base>.insteadOf key
    //    (the dotted-subsection spelling only parses because the subsection
    //    is split at the LAST dot — prove it, don't eyeball it).
    const cfg = join(dir, "gitconfig");
    for (const v of REWRITE_VALUES) {
      const r = run(["git", "config", "--file", cfg, "--add", `url.https://github.com/.insteadOf`, v]);
      assert.equal(r.status, 0, `git config refused ${v}: ${r.stderr}`);
    }
    const got = run(["git", "config", "--file", cfg, "--get-all", "url.https://github.com/.insteadOf"]);
    assert.equal(got.status, 0, got.stderr);
    assert.deepEqual(got.stdout.trim().split("\n"), REWRITE_VALUES, "the system gitconfig must carry exactly the four rewrites");

    // 2. The rewrites actually apply to a remote URL — offline, via
    //    ls-remote --get-url (URL expansion only, never a network call).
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

test("the ADR-0008 migration is complete: no deploy-key plumbing left in bin/", () => {
  // Scoped to the module's own dk_* symbols and the runner mount — NOT the
  // word "ssh" wholesale (the rewrites legitimately contain ssh:// URLs, and
  // init-repo.sh's legacy-asset advisory names .sandcastle/ssh on purpose).
  const r = spawnSync("grep", ["-rn", "-E", "dk_[a-z_]+|hostPath: \"\\.sandcastle/ssh\"|deploykey\\.sh", resolve(ROOT, "bin")], { encoding: "utf8" });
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
