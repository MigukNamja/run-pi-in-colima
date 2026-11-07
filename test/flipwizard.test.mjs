import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const FLIP = join(ROOT, "test", "e2e", "flip-wizard.sh");

const flip = () => readFileSync(FLIP, "utf8");

test("the flip wizard exists, is executable, parses as bash, and carries no comments", () => {
  assert.ok(statSync(FLIP).mode & 0o111, "must be executable");
  const r = spawnSync("bash", ["-n", FLIP], { encoding: "utf8" });
  assert.equal(r.status, 0, `bash -n must pass: ${r.stderr}`);
  const noC = spawnSync("node", [join(ROOT, "comment-gate", "src", "nocomments.mjs"), "check", FLIP], { encoding: "utf8" });
  assert.equal(noC.status, 0, `nocomments gate must pass: ${noC.stdout}${noC.stderr}`);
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

test("verification: store check, per-key presence, non-provider credentials byte-identical, stage-2 de-key move, preflight, final clean tree", () => {
  const s = flip();
  assert.match(s, /proxylifecycle\.mjs check --store-dir "\$STORE_DIR"/, "the store is checked with the shipped tool");
  assert.match(s, /provider-keys\.env/, "per-key presence is asserted in the store");
  assert.match(s, /non-provider credentials byte-identical in \.env/, "GH_TOKEN\/TAILSCALE_AUTHKEY lines are hash-compared against the backup");
  assert.match(s, /env_forwardable_names \.sandcastle\/forwards\.mjs/, "the de-key move reads the shipped forwardable vocabulary (never a hardcoded name list)");
  assert.match(s, /sed "s\/\^\[\[:space:\]\]\*\$\{k\}=\.\*\/\$\{k\}=\/"/, "the stage-2 move empties the .env copy in place (name-only marker stays; leading-whitespace valued lines the parser sees are covered too)");
  assert.match(s, /trap 'rm -f "\$FORWARDS\.fwtmp"' EXIT/, "the fwtmp staging file is removed on every exit path — no half-written secrets file survives a mid-run failure");
  assert.match(s, /sed_exprs="\$sed_exprs -e \/\^\$\{k\}=\/d"/, "the extend drops any existing line for a name it appends — no duplicate keys (the runtime's parseEnvText is last-wins, so a duplicate would silently override the store copy)");
  assert.match(s, /the manifest is names-only; \$FORWARDS is the one source \(stage 2, #337\)/, "the move says what it did and who owns the value now");
  assert.match(s, /the launcher's valued-line gate refuses this state at launch/, "a valued-but-unsupplied name is warned, with the exact remedy");
  const byteAt = s.indexOf("byte-identical in .env");
  const moveAt = s.indexOf(".stage2move");
  assert.ok(byteAt > -1 && moveAt > -1 && byteAt < moveAt, "the byte-identical-vs-backup check runs BEFORE the stage-2 move — it validates the migrate, not the wizard's own edit");
  assert.match(s, /launcher_preflight \$PROVIDER_NAMES/, "the launcher preflight runs in proxy mode as the launch-readiness gate");
  const tail = s.slice(s.indexOf("launcher_preflight"));
  assert.ok(tail.indexOf("git status --porcelain") > -1, "the tracked tree is asserted clean AFTER the migrate");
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
  assert.match(s, /no valued GH_TOKEN\/TAILSCALE_AUTHKEY in \$ENVF to source the forwards from/, "a named refusal when .env cannot source the forwards — the remedy pastes into forwards.env directly (the wizard cannot re-run post-migrate)");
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
