import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { copyProxyFamily, STAGED_FAMILY } from "../harness/lib/proxymodules.mjs";
import { e2eText, e2eParts } from "../harness/lib/e2esmokepaths.mjs";
import { cpTree } from "../harness/lib/cptree.mjs";
import { spawnBackstopMs } from "../harness/lib/spawnbackstop.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const FLIP = join(ROOT, "test", "e2e", "flip-wizard.sh");

const flip = () => e2eText(FLIP);

test("the flip wizard exists, is executable, parses as bash, and carries no comments", () => {
  assert.ok(statSync(FLIP).mode & 0o111, "must be executable");
  for (const part of e2eParts(FLIP)) {
    const r = spawnSync("bash", ["-n", part], { encoding: "utf8" });
    assert.equal(r.status, 0, `bash -n must pass for ${part}: ${r.stderr}`);
    const noC = spawnSync("node", [join(ROOT, "comment-gate", "src", "nocomments.mjs"), "check", part], { encoding: "utf8" });
    assert.equal(noC.status, 0, `nocomments gate must pass for ${part}: ${noC.stdout}${noC.stderr}`);
  }
});

test("the wizard derives the provider set, never hard-codes key names in assertions", () => {
  const s = flip();
  assert.match(s, /derive_provider_names\(\) \{/, "a derivation helper exists");
  for (const banned of ["GREENPT_API_KEY", "KAPITSA_API_KEY", "TENSORX_API_KEY"]) {
    assert.ok(!s.includes(banned), `the wizard must not hard-code ${banned} — provider names are derived from the models files`);
  }
  assert.match(s, /PROVIDER_NAMES.*==.*HOST_NAMES/, "host/staged agreement is asserted before anything changes");
});

test("preconditions: ancestry not equality, clean tracked tree, untracked .env + models.json", () => {
  const s = flip();
  assert.match(s, /git merge-base --is-ancestor/, "the wizard pins ancestry, so main may move past the merge commit");
  assert.match(s, /git status --porcelain --untracked-files=no/, "the tracked-tree hygiene gate is present");
  assert.match(s, /git ls-files --error-unmatch "\$ENVF"/, ".env must be verified untracked");
  assert.match(s, /git ls-files --error-unmatch "\$MODELSF"/, "models.json must be verified untracked");
  assert.match(s, /already migrated: a store exists/, "an idempotency refusal names the already-migrated state");
  assert.match(s, /partial migration state/, "a store-present-but-env-keyful state refuses instead of re-migrating");
});

test("the concurrent-launch gate refuses while a sandcastle container runs", () => {
  const s = flip();
  assert.match(s, /docker ps --format/, "running containers are listed");
  assert.match(s, /grep -i sandcastle/, "the list is filtered to sandcastle containers");
  assert.match(s, /the flip rewrites \.env under any live launch/, "the refusal names the .env rewrite hazard");
});

test("backup is verified byte-identical, 0700/0600, and warned off iCloud paths", () => {
  const s = flip();
  assert.match(s, /mkdir -m 0700/, "the backup dir is 0700 at creation");
  assert.match(s, /chmod 0600/, "backup files are 0600");
  assert.match(s, /backup verified byte-identical/, "hashes are verified before anything changes");
  assert.match(s, /iCloud-synced paths/, "the Desktop\/Documents iCloud warning is present");
});

test("the migrate failure path prints state + rollback without auto-restoring", () => {
  const s = flip();
  assert.match(s, /THE MIGRATION FAILED MIDWAY/, "the failure path is loud");
  assert.match(s, /mv \$STORE_DIR \$\{STORE_DIR\}\.failed/, "the half-built store is set aside, not deleted");
  assert.match(s, /cp -p \$BACKUP_DIR\/env \$ENVF/, "the restore commands are printed");
  assert.match(s, /paste the migrate output back/, "the human is told to paste evidence back");
});

test("the migrate is verified: store check, per-key presence, byte-identical non-provider credentials, preflight and a clean tree", () => {
  const s = flip();
  assert.match(s, /proxylifecycle\.mjs check --store-dir "\$STORE_DIR"/, "the store is checked with the shipped tool");
  assert.match(s, /provider-keys\.env/, "per-key presence is asserted in the store");
  assert.match(s, /non-provider credentials byte-identical in \.env/, "GH_TOKEN lines are hash-compared against the backup");
  const byteAt = s.indexOf("byte-identical in .env");
  const moveAt = s.indexOf(".stage2move");
  assert.ok(byteAt > -1 && moveAt > -1 && byteAt < moveAt, "the byte-identical-vs-backup check runs BEFORE the stage-2 move — it validates the migrate, not the wizard's own edit");
  assert.match(s, /launcher_preflight \$PROVIDER_NAMES/, "the launcher preflight runs in proxy mode as the launch-readiness gate");
  const tail = s.slice(s.indexOf("launcher_preflight"));
  assert.ok(tail.indexOf("git status --porcelain") > -1, "the tracked tree is asserted clean AFTER the migrate");
});

test("the stage-2 de-key move is vocabulary-scoped, staged atomically and duplicate-free", () => {
  const s = flip();
  assert.match(s, /env_forwardable_names \.sandcastle\/forwards\.mjs/, "the de-key move reads the shipped forwardable vocabulary (never a hardcoded name list)");
  assert.match(s, /sed "s\/\^\[\[:space:\]\]\*\$\{k\}=\.\*\/\$\{k\}=\/"/, "the stage-2 move empties the .env copy in place (name-only marker stays; leading-whitespace valued lines the parser sees are covered too)");
  assert.match(s, /trap 'rm -f "\$FORWARDS\.fwtmp"' EXIT/, "the fwtmp staging file is removed on every exit path — no half-written secrets file survives a mid-run failure");
  assert.match(s, /sed_exprs="\$sed_exprs -e \/\^\$\{k\}=\/d"/, "the extend drops any existing line for a name it appends — no duplicate keys (the runtime's parseEnvText is last-wins, so a duplicate would silently override the store copy)");
  assert.match(s, /the manifest is names-only; \$FORWARDS is the one source \(stage 2, #337\)/, "the move says what it did and who owns the value now");
  assert.match(s, /the launcher's valued-line gate refuses this state at launch/, "a valued-but-unsupplied name is warned, with the exact remedy");
});

test("rollback moves the store aside first — restoring files alone would strand proxy routing with plaintext keys", () => {
  const s = flip();
  const rollback = s.slice(s.indexOf("ROLLBACK"));
  const mvAt = rollback.indexOf("mv $STORE_DIR");
  const cpAt = rollback.indexOf("cp -p $BACKUP_DIR/env");
  assert.ok(mvAt > -1 && cpAt > -1, "both rollback commands are printed");
  assert.ok(mvAt < cpAt, "the store mv comes before the file restore — order is the contract");
  assert.match(
    rollback,
    /restoring the files alone would leave proxy routing with the/,
    "the wizard explains why the mv is required",
  );
});

test("forwards.env bootstrap: vocabulary-scoped, per-name extend, atomic 0600 fwtmp rename, refuse-without-source, store copy wins on divergence", () => {
  const s = flip();
  assert.match(s, /FORWARDS="\$STORE_DIR\/forwards\.env"/, "the forwards path is the store's forwards.env");
  assert.match(s, /\[\[ ! -f "\$FORWARDS" \]\]/, "create-only-when-missing is still expressed (the extend path appends missing names)");
  assert.match(s, /no valued GH_TOKEN in \$ENVF to source the forwards from/, "a named refusal when .env cannot source the forwards — the remedy pastes into forwards.env directly (the wizard cannot re-run post-migrate)");
  assert.match(s, /run bin\/tui\.sh --preflight to verify/, "the refusal's remedy ends at the launcher's own gate, not a wizard re-run");
  assert.match(s, /\( umask 077; : > "\$FORWARDS\.fwtmp" \)/, "the write is atomic-shaped: 0600 from birth (umask 077), staged in fwtmp");
  assert.match(s, /mv "\$FORWARDS\.fwtmp" "\$FORWARDS"/, "tmp-then-rename inside the 0700 store dir — no window where a token sits world-readable");
  assert.equal((s.match(/> "\$FORWARDS"/g) || []).length, 0, "no direct redirect into $FORWARDS anywhere — the only write path is the fwtmp rename");
  assert.match(s, /already supplies \$k with a different value — the store copy is authoritative/, "the exists-case warns on divergence without printing either value and never overwrites the store copy");
  assert.match(s, /forwards\.env carries no non-empty \$\{k\}/, "the launcher-demanded names (KEEP_NAMES) get an explicit supply note when forwards.env lacks them");
  assert.ok(!/\b(?:say|good|note|warn|die|echo)[\s(][^\n]*\$(?:k_val|env_val|fwd_val|gh_val|ts_val)/.test(s), "no credential value is ever echoed — values only flow file-to-file through the fwtmp redirect");
});

test("the rehearsal overrides are named and self-describing", () => {
  const s = flip();
  assert.match(s, /FLIP_WIZARD_HEAD_PIN/, "the head pin is overridable for rehearsals");
  assert.match(s, /FLIP_WIZARD_SKIP_DOCKER/, "the docker gate is overridable for rehearsals");
  assert.match(s, /rehearsal/, "rehearsal mode says what it skips");
});

const STAGE_HELPERS = [
  "wizard_preconditions",
  "wizard_backup",
  "wizard_dryrun",
  "wizard_migrate",
  "wizard_verify_store",
  "wizard_source_forwards",
  "wizard_verify_credentials",
  "wizard_verify_launch_ready",
  "wizard_summary",
];

const STAGE_BANNERS = [
  'stage "Preconditions"',
  'stage "Backup (the only copy of the plaintext keys)"',
  'stage "Dry run"',
  'stage "Migrate"',
  'stage "Verify"',
  'stage "Summary + rollback recipe"',
];

test("run_wizard is an orchestrator: stage banners in order and stage work in helpers", () => {
  const s = flip();
  for (const h of STAGE_HELPERS) {
    assert.match(s, new RegExp(`^${h}\\(\\) \\{`, "m"), `${h} is defined as a top-level stage helper`);
  }
  const start = s.indexOf("run_wizard() {");
  const body = s.slice(start, s.indexOf("\n}", start));
  const lines = body.split("\n").slice(1).map((l) => l.trim()).filter((l) => l.length > 0);
  const allowed = new Set([
    'banner "Stage-1 flip: move LLM provider keys into the credential-proxy store"',
    ...STAGE_BANNERS,
    ...STAGE_HELPERS,
  ]);
  for (const l of lines) {
    assert.ok(allowed.has(l), `run_wizard stays an orchestrator (banner, stage banners, helper calls only) — found: ${l}`);
  }
  assert.deepEqual(
    lines.filter((l) => l.startsWith("stage ")),
    STAGE_BANNERS,
    "the six stage banners appear exactly once, in the contract order",
  );
  assert.deepEqual(
    lines.filter((l) => STAGE_HELPERS.includes(l)),
    STAGE_HELPERS,
    "the stage helpers are called exactly once each, in execution order",
  );
});

test("every stage's own work lives inside its helper", () => {
  const s = flip();
  const bodyOf = (name) => {
    const at = s.indexOf(`${name}() {`);
    return s.slice(at, s.indexOf("\n}", at));
  };
  assert.match(bodyOf("wizard_preconditions"), /git merge-base --is-ancestor/, "the ancestry pin lives in the preconditions helper");
  assert.match(bodyOf("wizard_preconditions"), /docker ps --format/, "the concurrent-launch gate lives in the preconditions helper");
  assert.match(bodyOf("wizard_backup"), /^  BACKUP_DIR=/m, "BACKUP_DIR is set inside the backup helper");
  assert.match(bodyOf("wizard_backup"), /^  PRE_KEEP=/m, "PRE_KEEP is collected inside the backup helper");
  assert.match(bodyOf("wizard_source_forwards"), /FORWARDS="\$STORE_DIR\/forwards\.env"/, "the forwards path is established inside the source helper");
  assert.match(bodyOf("wizard_source_forwards"), /env_forwardable_names \.sandcastle\/forwards\.mjs/, "the vocabulary read lives in the source helper");
  assert.match(bodyOf("wizard_dekey_env_line"), /\.stage2move/, "the stage-2 de-key move lives in the credentials helper");
  assert.match(bodyOf("wizard_verify_launch_ready"), /launcher_preflight \$PROVIDER_NAMES/, "the launch-readiness gate lives in its own helper");
  assert.match(bodyOf("wizard_summary"), /ROLLBACK/, "the rollback recipe lives in the summary helper");
});

test("state that crosses a stage boundary is never declared local", () => {
  const s = flip();
  for (const v of ["BACKUP_DIR", "PRE_KEEP", "HOST_NAMES", "PROVIDER_NAMES", "VOCAB", "FORWARDS"]) {
    assert.ok(!new RegExp(`\\blocal\\s+${v}\\b`).test(s), `${v} crosses a stage boundary and must never be declared local — a local would silently empty it for every later stage`);
  }
});

function wizardFixture() {
  const home = mkdtempSync(join(tmpdir(), "flipwiz-home."));
  const fix = mkdtempSync(join(tmpdir(), "flipwiz-fix."));
  mkdirSync(join(fix, "bin", "lib"), { recursive: true });
  mkdirSync(join(fix, ".sandcastle"), { recursive: true });
  mkdirSync(join(home, ".pi", "agent"), { recursive: true });
  cpTree(join(ROOT, "bin", "migrate-proxy-stage1.sh"), join(fix, "bin", "migrate-proxy-stage1.sh"));
  cpTree(join(ROOT, "bin", "lib", "envcheck.sh"), join(fix, "bin", "lib", "envcheck.sh"));
  cpTree(join(ROOT, "bin", "lib", "envchecklib"), join(fix, "bin", "lib", "envchecklib"), { recursive: true });
  copyProxyFamily(join(fix, ".sandcastle"));
  const models = JSON.stringify({
    providers: {
      fixtureprov: { baseUrl: "https://api.fixture.example/v1", apiKey: "${FIXTURE_PROVIDER_API_KEY}", model: "fixture-model" },
    },
  });
  writeFileSync(join(home, ".pi", "agent", "models.json"), models + "\n");
  writeFileSync(join(fix, ".sandcastle", "models.json"), models + "\n");
  writeFileSync(join(fix, ".sandcastle", ".env"), "FIXTURE_PROVIDER_API_KEY=fixture-key-value-1234567890\nGH_TOKEN=fixture-gh-token-value\n");
  chmodSync(join(fix, ".sandcastle", ".env"), 0o600);
  chmodSync(join(fix, ".sandcastle", "models.json"), 0o600);
  const git = (words) => {
    const r = spawnSync("git", ["-c", "user.email=flipwizard@test.invalid", "-c", "user.name=flipwizard", "-c", "commit.gpgsign=false", ...words], { cwd: fix, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${words.join(" ")} failed: ${r.stderr}`);
    return r.stdout.trim();
  };
  git(["init"]);
  git(["add", "bin", ...STAGED_FAMILY.map((f) => join(".sandcastle", f))]);
  git(["commit", "-m", "fixture"]);
  return { home, fix, head: git(["rev-parse", "HEAD"]) };
}

test("a successful run reaches the summary with BACKUP_DIR non-empty", () => {
  const { home, fix, head } = wizardFixture();
  try {
    const r = spawnSync("bash", [FLIP], {
      cwd: fix,
      input: "y\ny\ny\ny\n",
      encoding: "utf8",
      timeout: spawnBackstopMs(),
      env: { ...process.env, HOME: home, FLIP_WIZARD_HEAD_PIN: head, FLIP_WIZARD_SKIP_DOCKER: "1" },
    });
    assert.equal(r.status, 0, `the wizard must run to the summary:\n${r.stdout}\n${r.stderr}`);
    assert.match(r.stdout, /FLIPPED: this checkout now routes LLM traffic through the per-run proxy/, "the run reaches the summary stage");
    const esc = home.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const m = r.stdout.match(new RegExp(`backup\\s+(${esc}/\\.sandcastle-backups/\\d{8}-\\d{6}) \\(0700 dir`));
    assert.ok(m, `the summary's rollback anchor names a non-empty BACKUP_DIR under ${join(home, ".sandcastle-backups")}:\n${r.stdout}`);
    const backupDir = m[1];
    assert.equal(statSync(backupDir).mode & 0o777, 0o700, "the backup dir is 0700");
    for (const f of ["env", "models.json", "host-models.json"]) {
      assert.equal(statSync(join(backupDir, f)).mode & 0o777, 0o600, `the backup copy ${f} exists at 0600`);
    }
  } finally {
    rmSync(fix, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
});