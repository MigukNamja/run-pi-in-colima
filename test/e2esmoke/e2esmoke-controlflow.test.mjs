import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT, SMOKE, smoke, wizard } from "../../harness/lib/e2esmokepaths.mjs";
import { cpTree } from "../../harness/lib/cptree.mjs";

test("the #334 refusal probe's control flow survives the exit-based refusal — executed, not grep-pinned", () => {
  const s = smoke();
  const cpMark = 'cp .sandcastle/.env "$WORK/.env.clean"';
  const closerMark = ') || fail "#334 refusal probe failed';
  const cpAt = s.indexOf(cpMark);
  const closerAt = s.indexOf(closerMark);
  assert.ok(cpAt > -1 && closerAt > cpAt, "the probe block is extractable between its .env.clean capture and its fail line");
  const srcAt = s.lastIndexOf('source bin/lib/launcherlib.sh || exit 1', cpAt);
  assert.ok(srcAt > -1, "the probe sources the launcher's own preflight before probing it");
  const block = s.slice(srcAt, closerAt);
  const refusalDie = 'launcher_preflight() { env_die "credential-proxy gate: 1 provider key line(s) for [GREENPT_API_KEY] in .sandcastle/.env — in proxy mode the runner must never see these names"; }';
  const run = (stub) => {
    const dir = mkdtempSync(join(tmpdir(), "refusal-probe-"));
    try {
      mkdirSync(join(dir, "bin/lib"), { recursive: true });
      mkdirSync(join(dir, ".sandcastle"), { recursive: true });
      copyFileSync(join(ROOT, "bin", "lib", "envcheck.sh"), join(dir, "bin", "lib", "envcheck.sh"));
      cpTree(join(ROOT, "bin", "lib", "envchecklib"), join(dir, "bin", "lib", "envchecklib"), { recursive: true, filter: () => true });
      writeFileSync(join(dir, "bin", "lib", "launcherlib.sh"), `source "$(dirname "\${BASH_SOURCE[0]}")/envcheck.sh"\n${stub}\n`);
      writeFileSync(join(dir, ".sandcastle", ".env"), "GH_TOKEN=e2e-hex\n");
      chmodSync(join(dir, ".sandcastle", ".env"), 0o600);
      const harness = `fail() { printf 'ERROR: %s\\n' "$*" >&2; exit 1; }\n${block}\nexit $?`;
      const r = spawnSync("bash", ["-c", harness], { env: { ...process.env, WORK: dir, FIXTURE: dir }, cwd: dir, encoding: "utf8" });
      return {
        status: r.status,
        stderr: r.stderr,
        refusalErr: readFileSync(join(dir, "refusal.err"), "utf8"),
        envAfter: readFileSync(join(dir, ".sandcastle", ".env"), "utf8"),
      };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const refused = run(refusalDie);
  assert.equal(refused.status, 0, `the probe must survive the refusal (env_die exits; the ( ) wrap contains it) and reach the restore+cmp assertions — stderr: ${refused.stderr}`);
  assert.match(refused.refusalErr, /GREENPT_API_KEY/, "the refusal names the offending key (count + names, never values)");
  assert.ok(!refused.refusalErr.includes("e2e-hex"), "the refusal names the key, never its value — the same contract the failure dump tails into the human's terminal");
  assert.equal(refused.envAfter, "GH_TOKEN=e2e-hex\n", "the probe's empty-line edit is restored byte-identical against the .env.clean baseline");
  const notRefused = run("launcher_preflight() { return 0; }");
  assert.equal(notRefused.status, 1, "a preflight that fails to refuse must fail the probe");
  assert.match(notRefused.stderr, /did not refuse/, "the did-not-refuse branch names the open ambient channel loudly");
});

test("the smoke documents its offline-contract exemption up front", () => {
  assert.match(smoke(), /NOT offline/, "the header names the exemption — opt-in, never push/PR CI");
});

test("the wizard walks the colima steps, states duration and output, and runs the smoke", () => {
  const w = wizard();
  assert.match(w, /colima start/, "the daemon step is colima start (the repo-standard host path)");
  assert.match(w, /brew install colima docker/, "the one-time install hint");
  assert.match(w, /docker info/, "the verification step");
  assert.match(w, /host-wizard|smoke\.sh/, "hands off to the smoke");
  assert.match(w, /first run 5-15 min/, "expected duration stated (issue scope)");
  assert.match(w, /E2E SMOKE: PASS/, "expected output stated");
  assert.match(w, /! -t 0/, "the non-interactive branch exists");
  const nb = w.slice(w.indexOf("if [[ ! -t 0 ]]"), w.indexOf("ask() {"));
  assert.match(nb, /exit 0/, "the runbook branch is informational (exit 0)");
});

test("isolation: the npm-test glob cannot pick up the e2e tree, and no .test.mjs lives there", () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  assert.equal(
    pkg.scripts.test,
    'node scripts/test-parallel.mjs "test/**/*.test.mjs" "payload/**/*.test.mjs" "guards/**/*.test.mjs" ".github/scripts/test/**/*.test.mjs" "bin/test/**/*.test.mjs" "scanners/test/**/*.test.mjs" "bin/lib/slice/tpl/test/**/*.test.mjs" "bin/lib/image/test/**/*.test.mjs" "bin/lib/test/**/*.test.mjs" "credential-proxy/test/**/*.test.mjs" "afk-run/test/**/*.test.mjs" "herdr/test/**/*.test.mjs" "tui-run/test/**/*.test.mjs" "vmguard/test/**/*.test.mjs" "vito/credential-proxy/test/**/*.test.mjs" "vito/cezar-image/test/**/*.test.mjs" "vito/cezar-launch/test/**/*.test.mjs" "comment-gate/test/**/*.test.mjs"',
    "explicit globs only (the parallel runner shards them into two node --test processes) — the e2e tree stays unswept (this file is the e2e tree's offline sentinel) and each service folder joins by name, as does the host-only gate folder (#422)",
  );
  const e2e = readdirSync(join(ROOT, "test", "e2e"));
  assert.ok(!e2e.some((f) => f.endsWith(".test.mjs")), `no offline-suite tests inside test/e2e (found: ${e2e})`);
  assert.ok(
    e2e.includes("smoke.sh") && e2e.includes("host-wizard.sh") && e2e.includes("reprovision.sh"),
    "the smoke + wizard + re-provision scenario ship together",
  );
});
