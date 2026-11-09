/**
 * Seam: with GitHub Actions usage-blocked (#413, #416) the push is the repo's
 * enforcement boundary. .githooks/pre-push delegates to
 * .github/scripts/verify-local.sh --strict for the comment gate, the secret scan
 * and the complexity baseline, for every committer, and blocks on any of them
 * refusing — including when a tool is simply missing, since no runner will pick
 * the check up afterwards. These tests drive the hook as git does, through
 * stdin, over a throwaway repo with stub tools, so the assertions are about
 * which steps run, in which order, and what a human is told when one refuses.
 * The fixture's PATH is sanitised to the stub bin plus a fixture dir that
 * symlinks the node running the test (#463): the comment step invokes bare
 * node, so the interpreter under test must be the one the gate finds, without
 * dragging in the node binary's own directory or /usr/local/bin — either would
 * leak a system-installed gitleaks (image-baked since #497) into the
 * missing-tool simulations.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const HOOK = join(ROOT, ".githooks", "pre-push");
const VERIFY = join(ROOT, ".github", "scripts", "verify-local.sh");
const BASH = spawnSync("bash", ["-c", "command -v bash"], { encoding: "utf8" }).stdout.trim();

let FIXTURE_NODE_BIN = null;
function fixtureNodeBin() {
  if (!FIXTURE_NODE_BIN) {
    FIXTURE_NODE_BIN = mkdtempSync(join(tmpdir(), "pushgate-node-"));
    symlinkSync(process.execPath, join(FIXTURE_NODE_BIN, "node"));
  }
  return FIXTURE_NODE_BIN;
}
const STUB_GITLEAKS = `#!/usr/bin/env bash\nprintf 'gitleaks %s\\n' "$*" >> "$FAKE_CALLS"\nexit "\${FAKE_GITLEAKS_RC:-0}"\n`;
const STUB_NPM = `#!/usr/bin/env bash\nprintf 'npm %s\\n' "$*" >> "$FAKE_CALLS"\nprintf 'stub complexity\\n'\nexit "\${FAKE_NPM_RC:-0}"\n`;

function withRepo(fn) {
  const dir = mkdtempSync(join(tmpdir(), "pushgate-"));
  const bin = mkdtempSync(join(tmpdir(), "pushgate-bin-"));
  const home = mkdtempSync(join(tmpdir(), "pushgate-home-"));
  const calls = join(dir, ".fake-calls");
  const g = (...args) => {
    const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
    return r.stdout;
  };
  try {
    writeFileSync(join(bin, "gitleaks"), STUB_GITLEAKS);
    chmodSync(join(bin, "gitleaks"), 0o755);
    writeFileSync(join(bin, "npm"), STUB_NPM);
    chmodSync(join(bin, "npm"), 0o755);

    g("init", "-q", "-b", "main");
    g("config", "user.email", "test@example.com");
    g("config", "user.name", "Test");
    g("config", "commit.gpgsign", "false");
    g("config", "core.hooksPath", ".githooks");

    mkdirSync(join(dir, ".githooks"), { recursive: true });
    cpSync(HOOK, join(dir, ".githooks", "pre-push"));
    chmodSync(join(dir, ".githooks", "pre-push"), 0o755);
    mkdirSync(join(dir, ".github", "scripts"), { recursive: true });
    cpSync(VERIFY, join(dir, ".github", "scripts", "verify-local.sh"));
    mkdirSync(join(dir, "comment-gate", "src", "nocomments"), { recursive: true });
    cpSync(join(ROOT, "comment-gate", "src", "nocomments.mjs"), join(dir, "comment-gate", "src", "nocomments.mjs"));
    cpSync(join(ROOT, "comment-gate", "src", "nocomments"), join(dir, "comment-gate", "src", "nocomments"), { recursive: true });

    writeFileSync(join(dir, "app.mjs"), "export const BASE = 1;\n");
    g("add", "-A");
    g("commit", "-q", "-m", "base");
    g("update-ref", "refs/remotes/origin/main", g("rev-parse", "HEAD").trim());

    return fn({ dir, bin, home, calls, g, commit: (msg, files) => {
      const shq = (s) => `'${s.replaceAll("'", `'\\''`)}'`;
      const writes = Object.entries(files)
        .map(([path, body]) => `printf '%s' ${shq(body)} > ${shq(join(dir, path))}`)
        .join(" && ");
      if (writes) {
        const w = spawnSync("bash", ["-c", writes], { encoding: "utf8" });
        assert.equal(w.status, 0, w.stderr);
      }
      g("add", "-A");
      g("commit", "-q", "-m", msg);
      return g("rev-parse", "HEAD").trim();
    } });
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(bin, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
}

function pushEnv(repo, extra = {}) {
  return {
    ...process.env,
    HOME: repo.home,
    PATH: `${repo.bin}:${fixtureNodeBin()}:/usr/bin:/bin`,
    FAKE_CALLS: repo.calls,
    ...extra,
  };
}

function push(repo, stdin = "", env = {}) {
  const r = spawnSync(BASH, [join(repo.dir, ".githooks", "pre-push")], {
    cwd: repo.dir,
    encoding: "utf8",
    input: stdin,
    env: pushEnv(repo, env),
  });
  const out = `${r.stdout || ""}${r.stderr || ""}`;
  const calls = (() => {
    try {
      return readFileSync(repo.calls, "utf8");
    } catch {
      return "";
    }
  })();
  return { status: r.status, out, calls };
}

test("#416: a clean push runs the comment gate, the secret scan and complexity, then lets the push through", () => {
  withRepo((repo) => {
    repo.commit("a clean change", { "app.mjs": "export const BASE = 1;\nexport const NEXT = 2;\n" });
    const r = push(repo);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /pre-push: gating origin\/main\.\.HEAD \(1 commit\(s\)\) — comments secrets complexity/);
    assert.match(r.out, /PASS comments/);
    assert.match(r.out, /PASS secrets/);
    assert.match(r.out, /PASS complexity/);
    assert.match(r.calls, /gitleaks git --redact --log-opts origin\/main\.\.HEAD \./, "the scan covers exactly the pushed range");
    assert.match(r.calls, /npm run --silent complexity/, "the baseline gate runs");
    assert.match(r.out, /repowise-gate: skipped/, "the shape ratchet stays advisory about environment");
  });
});

test("#463: the pre-push env resolves node to the same binary the test runs under", () => {
  withRepo((repo) => {
    const r = spawnSync(BASH, ["-c", "command -v node"], {
      cwd: repo.dir,
      encoding: "utf8",
      env: pushEnv(repo),
    });
    assert.equal(r.status, 0, `node must resolve on the gate's PATH, got: ${r.stderr}`);
    assert.equal(
      realpathSync(r.stdout.trim()),
      realpathSync(process.execPath),
      "the comment gate must run the interpreter driving this test, not a host fallback",
    );
  });
});

test("#416: a banned comment on a pushed commit blocks the push and names the fix", () => {
  withRepo((repo) => {
    repo.commit("a comment", { "app.mjs": "export const BASE = 1;\n// banned comment\n" });
    const r = push(repo);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /FAIL comments/);
    assert.match(r.out, /pre-push: push blocked — one of: comments secrets complexity refused these commits/);
    assert.match(r.out, /npm run verify -- --strict --only comments/, "the human is handed the same command the hook ran");
  });
});

test("#416: a secret finding blocks the push, and the allowlist route is named instead of a bypass", () => {
  withRepo((repo) => {
    repo.commit("a change", { "app.mjs": "export const BASE = 1;\nexport const NEXT = 2;\n" });
    const r = push(repo, "", { FAKE_GITLEAKS_RC: "1" });
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /FAIL secrets/);
    assert.match(r.out, /scoped\s+\[\[allowlists\]\] entry in \.gitleaks\.toml, never a bypass/);
  });
});

test("#416: a complexity regression blocks the push", () => {
  withRepo((repo) => {
    repo.commit("a change", { "app.mjs": "export const BASE = 1;\nexport const NEXT = 2;\n" });
    const r = push(repo, "", { FAKE_NPM_RC: "1" });
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /FAIL complexity/);
    assert.match(r.out, /--rebaseline is deliberate/);
  });
});

test("#416: a missing gitleaks blocks the push — with no runner there is no second chance", () => {
  withRepo((repo) => {
    rmSync(join(repo.bin, "gitleaks"));
    repo.commit("a change", { "app.mjs": "export const BASE = 1;\nexport const NEXT = 2;\n" });
    const r = push(repo);
    assert.equal(r.status, 1, r.out, "a tool-less machine must not push unverified");
    assert.match(r.out, /FAIL secrets — the step cannot run here: install gitleaks/);
    assert.ok(!/SKIP secrets/.test(r.out), "a strict run never skips a gate it was asked for");
  });
});

test("#416: pushes with nothing to verify stay out of the way", () => {
  withRepo((repo) => {
    const clean = push(repo);
    assert.equal(clean.status, 0, clean.out);
    assert.match(clean.out, /pre-push: skipped — no commits ahead of origin\/main/);

    const head = repo.commit("a change", { "app.mjs": "export const BASE = 1;\nexport const NEXT = 2;\n" });
    const other = push(repo, `refs/heads/other ${"0".repeat(40)} refs/heads/other ${head}\n`);
    assert.equal(other.status, 0, other.out);
    assert.match(other.out, /pre-push: skipped — the pushed ref is not HEAD \(branch delete or tag push\)/);
  });
});

test("#416: the hook is executable, delegating, and carries no bypass switch", () => {
  const src = readFileSync(HOOK, "utf8");
  assert.ok(src.startsWith("#!/usr/bin/env bash"));
  assert.match(src, /verify-local\.sh"/, "the hook delegates to the local mirror, not a copy of its commands");
  assert.match(src, /--strict "\$\{ONLY\[@\]\}"/, "the mirror runs strict: a missing tool fails instead of skipping");
  assert.ok(!/SKIP_GATE|REPOWISE_GATE|--no-verify|skip.*force/i.test(src.split("\n").filter((l) => !l.trim().startsWith("#")).join("\n")),
    "no environment switch may turn the floor off");
  assert.match(src, /git push --no-verify/, "the one real bypass is documented in the hook itself");
});
