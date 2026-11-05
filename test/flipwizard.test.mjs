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
  const noC = spawnSync("node", [join(ROOT, "bin", "lib", "nocomments.mjs"), "check", FLIP], { encoding: "utf8" });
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

test("verification: store check, per-key presence, non-provider credentials byte-identical, preflight, final clean tree", () => {
  const s = flip();
  assert.match(s, /proxylifecycle\.mjs check --store-dir "\$STORE_DIR"/, "the store is checked with the shipped tool");
  assert.match(s, /provider-keys\.env/, "per-key presence is asserted in the store");
  assert.match(s, /non-provider credentials byte-identical in \.env/, "GH_TOKEN\/TAILSCALE_AUTHKEY lines are hash-compared against the backup");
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

test("forwards.env bootstrap: create-only-when-missing, atomic 0600, refuse-without-source, exists-case never writes", () => {
  const s = flip();
  assert.match(s, /FORWARDS="\$STORE_DIR\/forwards\.env"/, "the forwards path is the store's forwards.env");
  assert.match(s, /\[\[ ! -f "\$FORWARDS" \]\]/, "create-only-when-missing — an existing forwards.env is never rewritten");
  assert.match(s, /env_require_forward's die is stage-accurate|bootstrapped \$FORWARDS \(0600\) with the GH_TOKEN forward from \.env/, "the bootstrap says what it did and who owns the next move");
  assert.match(s, /\( umask 077; printf/, "the write is atomic-shaped: 0600 from birth (umask 077), not write-then-chmod");
  assert.match(s, /> "\$FORWARDS\.fwtmp" && mv "\$FORWARDS\.fwtmp" "\$FORWARDS"/, "tmp-then-rename inside the 0700 store dir — no window where the token sits world-readable");
  assert.equal((s.match(/> "\$FORWARDS"/g) || []).length, 0, "no direct redirect into $FORWARDS anywhere — the only write path is the fwtmp rename");
  assert.match(s, /\.env has no GH_TOKEN value to forward/, "a named refusal when .env cannot source the forward — the wizard never asks for the value on stdin");
  assert.match(s, /stage 1 keeps the value in both places; stage 2 owns moving it out of \.env/, "the both-copies posture is stated — GH_TOKEN stays in .env (installer + rollback demand it)");
  assert.match(s, /forwards\.env GH_TOKEN differs from \.env's/, "the exists-case warns on divergence without printing either value");
  assert.ok(!/printf '%s' "\$gh_|echo "\$gh_/.test(s), "the token value is never echoed or passed on argv — only redirected into the fwtmp file");
});

test("the rehearsal overrides are named and self-describing", () => {
  const s = flip();
  assert.match(s, /FLIP_WIZARD_HEAD_PIN/, "the head pin is overridable for rehearsals");
  assert.match(s, /FLIP_WIZARD_SKIP_DOCKER/, "the docker gate is overridable for rehearsals");
  assert.match(s, /rehearsal/, "rehearsal mode says what it skips");
});
