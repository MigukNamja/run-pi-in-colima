/**
 * #334 run-4: phase_models_file's store-aware preservation and legacy
 * copy-all path, the structural pins over the phase wiring, and the stage-2
 * conditionals (names-only manifest, stale valued GH_TOKEN warn).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { KEYGATE, KEYGATE_PRELUDE, runKeyGatePhase, runLib, withProxyFixture } from "./envcheck-helpers.mjs";

test("#334 run-4: phase_models_file preserves a proxy-shaped models.json when the store is live — the migration owns the file", () => {
  withProxyFixture(({ repo, staged, home }) => {
    const before = readFileSync(staged, "utf8");
    const r = spawnSync("bash", ["-c", [
      KEYGATE_PRELUDE,
      `source ${JSON.stringify(resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "modelsfile.sh"))} || exit 9`,
      `REPO=${JSON.stringify(repo)}`,
      `MODELS_SRC=${JSON.stringify(join(home, ".pi", "agent", "models.json"))}`,
      "cd \"$REPO\" || exit 9",
      "phase_models_file",
    ].join("\n"), "run"], { encoding: "utf8", env: { ...process.env, RPI_PROXY_STORE_DIR: join(home, ".sandcastle-secrets") } });
    assert.equal(r.status, 0, `phase_models_file failed: ${r.stderr}`);
    assert.match(r.stdout, /preserved — the credential-proxy store is live/, "the preserve line is named (reprovision 4/4 greps it)");
    assert.equal(readFileSync(staged, "utf8"), before, "the staged proxy-shaped models.json is byte-identical — the migration is not undone");
    assert.ok(!existsSync(join(repo, ".sandcastle", "models.json.new")), "no pending copy is left behind");
  });
});

test("#334 run-4: phase_models_file still writes when no store is live — the legacy copy-all path stands", () => {
  withProxyFixture(({ repo, staged, home }) => {
    const r = spawnSync("bash", ["-c", [
      KEYGATE_PRELUDE,
      `source ${JSON.stringify(resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "modelsfile.sh"))} || exit 9`,
      `REPO=${JSON.stringify(repo)}`,
      `MODELS_SRC=${JSON.stringify(join(home, ".pi", "agent", "models.json"))}`,
      "cd \"$REPO\" || exit 9",
      "phase_models_file",
    ].join("\n"), "run"], { encoding: "utf8", env: { ...process.env, RPI_PROXY_STORE_DIR: join(home, "nowhere") } });
    assert.equal(r.status, 0, `phase_models_file failed: ${r.stderr}`);
    assert.match(readFileSync(staged, "utf8"), /api\.greenpt\.invalid/, "the legacy path copies the host set (translated)");
    assert.match(readFileSync(staged, "utf8"), /host\.docker\.internal|api\.greenpt\.invalid/, "translation ran or the URL passed through");
  });
});

test("#334/#357 the store branch is the only gate, and the store-live checks live in the helper defined before it", () => {
  const keygate = readFileSync(KEYGATE, "utf8");
  const live = keygate.indexOf("if env_proxy_store_live;");
  const branchElse = keygate.indexOf("\nelse", live);
  const storeGate = keygate.indexOf("env_proxy_store_has_keys $PK_REQUIRED_LIST");
  const fwd = keygate.indexOf('env_require_forward "$PROXY_STORE_DIR/forwards.env" GH_TOKEN');
  const refuse = keygate.indexOf("env_refuse_proxy_provider_env_entries");
  const helper = keygate.indexOf("kg_proxy_gate_checks() {");
  const helperEnd = keygate.indexOf("\n}", helper);
  assert.ok(live > -1, "the store-presence branch is missing from phase_key_gate");
  assert.ok(helper > -1 && helper < live, "the store-live checks live in kg_proxy_gate_checks, defined before the phase that branches to it");
  assert.ok(branchElse > live && keygate.slice(live, branchElse).includes("kg_proxy_gate_checks"), "the store-live branch CALLS kg_proxy_gate_checks — the helper is wired in, not dead code beside it");
  assert.ok(keygate.slice(branchElse).includes("provisioning continues, launching does not"), "the else branch is the warn-and-continue posture (#357)");
  assert.ok(storeGate > helper && storeGate < helperEnd, "the provider keys gate against the store's provider-keys.env inside the helper (#357)");
  assert.ok(refuse > helper && refuse < helperEnd, "the D1 refusal fires inside the helper's body (a pasted provider line dies at install time)");
  assert.ok(fwd > helper && fwd < helperEnd, "forwards.env GH_TOKEN is required inside the helper's body (the installer is a superset of the launcher)");
  assert.ok(!keygate.includes("PROXY_GATE_STORE"), "the key-gate local reuses the launcherlib store-var name (the refusal census waives $PROXY_STORE_DIR as runtime state)");
  assert.ok(!keygate.includes(".env.example"), "#357: the key-gate phase never writes a credential template");
});

test("#334/#357 modelsfile branches on the same trigger and preserves a live store", () => {
  const modelsfile = readFileSync(resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "modelsfile.sh"), "utf8");
  assert.match(modelsfile, /if env_proxy_store_live; then/, "phase_models_file branches on the same store-presence trigger");
  assert.match(modelsfile, /preserved — the credential-proxy store is live/, "the preserve line is pinned (reprovision 4/4 greps it)");
});

test("#334/#357 the reprovision scenario hands the store over and fails fast without it", () => {
  const reprovision = readFileSync(resolve(import.meta.dirname, "..", "..", "..", "test", "e2e", "reprovision.sh"), "utf8");
  assert.match(reprovision, /E2E_PROXY_STORE_DIR is empty/, "the reprovision scenario fail-fasts without the store handoff");
  assert.match(reprovision, /RPI_PROXY_STORE_DIR="\$E2E_PROXY_STORE_DIR" bash "\$INSTALLER"/, "the installer re-run receives the store");
  assert.match(reprovision, /launcher_preflight \|\| exit 1/, "the 4/4 matrix is the no-arg launcher_preflight (#357: the store derives the names)");
  assert.match(reprovision, /\.env\.example exists after re-provisioning/, "#357: the scenario asserts the installer never writes .env.example");
  assert.match(reprovision, /proxy mode: provider values live in the store/, "5/6 asserts it passed in proxy mode, not by legacy fall-through");
});

test("#334/#357 the smoke hands the 3b store to 5/6 and pins the store-absent refusal", () => {
  const smoke = readFileSync(resolve(import.meta.dirname, "..", "..", "..", "test", "e2e", "smoke.sh"), "utf8");
  assert.match(smoke, /E2E_PROXY_STORE_DIR="\$WORK\/store"/, "the smoke hands the 3b store to 5/6");
  assert.match(smoke, /bin\/bootstrap-store\.sh/, "#357: the smoke pins the store-absent refusal naming the fresh-host remedy");
});

test("#337 stage 2: the forward gates never read the .env value — the valued-line gate owns the both-copies refusal", () => {
  withProxyFixture(({ home, envf }) => {
    const fwd = join(home, ".sandcastle-secrets", "forwards.env");
    const r1 = runLib(`env_require_forward "${fwd}" GH_TOKEN`);
    assert.equal(r1.status, 0, `the proxy-branch forward demand must pass with both copies non-empty: ${r1.stderr}`);
    const r2 = runLib(`env_check_forward_names "${envf}" "${fwd}"`);
    assert.equal(r2.status, 0, `a valued .env GH_TOKEN is not a name-only declaration — no forward supply needed beyond the demand gate: ${r2.stderr}`);
  });
});

test("#337/#357: env_require_forward's missing-list die names the store and bin/bootstrap-store.sh (the both-copies sentence is retired)", () => {
  withProxyFixture(({ home, envf }) => {
    const fwd = join(home, ".sandcastle-secrets", "forwards.env");
    assert.ok(!existsSync(fwd), "the forwards:null fixture means no forward list exists");
    const r = runLib(`env_require_forward "${fwd}" GH_TOKEN`);
    assert.equal(r.status, 1, "a missing forward list must refuse");
    assert.match(r.stderr, /is required for this launch but no forward list exists at .*forwards\.env/);
    assert.match(r.stderr, /run bin\/bootstrap-store\.sh \(it writes the store's forwards\.env, 0600, outside the repo\), then re-run/);
    assert.doesNotMatch(r.stderr, /Stage 1 keeps the value in both/);
    assert.doesNotMatch(r.stderr, /stage 2 owns removing it from \.env/);
    assert.doesNotMatch(r.stderr, /\.env\.example/);
  }, { forwards: null });
});

test("#337/#357: the key-gate phase has no legacy .env GH_TOKEN demand — the store's forwards.env is the only GH_TOKEN gate", () => {
  const keygate = readFileSync(resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "keygate.sh"), "utf8");
  const live = keygate.indexOf("if env_proxy_store_live;");
  const branchElse = keygate.indexOf("\nelse", live);
  const refuse = keygate.indexOf("env_refuse_proxy_provider_env_entries");
  const helperEnd = keygate.indexOf("\n}", keygate.indexOf("kg_proxy_gate_checks() {"));
  assert.ok(live > -1 && branchElse > live, "the proxy branch exists in phase_key_gate");
  assert.ok(refuse > -1 && refuse < helperEnd, "the D1 provider-env refusal is inside kg_proxy_gate_checks (its body is the whole store-live gate)");
  assert.equal((keygate.match(/env_require_key/g) ?? []).length, 0, "#357: no env_require_key demand remains in the key-gate phase");
  assert.equal((keygate.match(/env_require_forward "[^"]*forwards\.env" GH_TOKEN/g) ?? []).length, 1, "the store-side GH_TOKEN demand appears exactly once");
  assert.ok(!keygate.includes("PASTE GH_TOKEN"), "the legacy paste instruction is retired with the .env gate");
  assert.ok(keygate.slice(branchElse).includes("provisioning continues, launching does not"), "the else branch warns-and-continues — the GH_TOKEN demand belongs to the store-live gate only");
});

test("#337 stage 2: phase_key_gate passes in proxy mode with the names-only manifest — the conditioned demand never fires", () => {
  withProxyFixture(({ repo, envf, home, staged }) => {
    const before = readFileSync(staged, "utf8");
    writeFileSync(envf, "GH_TOKEN=\nOBSIDIAN_API_KEY=\n");
    chmodSync(envf, 0o600);
    const rNameOnly = runKeyGatePhase(repo, home);
    assert.equal(rNameOnly.status, 0, `a names-only manifest must pass the installer in proxy mode: ${rNameOnly.stderr}`);
    assert.match(rNameOnly.stdout, /key check OK/);
    assert.ok(!rNameOnly.stderr.includes("WARNING"), "no stale-copy warning on the de-keyed state");
    writeFileSync(envf, "OBSIDIAN_API_KEY=\n");
    chmodSync(envf, 0o600);
    const rAbsent = runKeyGatePhase(repo, home);
    assert.equal(rAbsent.status, 0, `an absent GH_TOKEN line must pass in proxy mode — the demand is store-custody-conditioned: ${rAbsent.stderr}`);
    assert.equal(readFileSync(staged, "utf8"), before, "the key gate never writes");
  });
});

test("#337 stage 2: phase_key_gate warns (never refuses) when a stale valued .env GH_TOKEN survives in proxy mode — the launcher owns the refusal", () => {
  withProxyFixture(({ repo, envf, home }) => {
    writeFileSync(envf, "GH_TOKEN=github_pat_e2e\n");
    chmodSync(envf, 0o600);
    const r = runKeyGatePhase(repo, home);
    assert.equal(r.status, 0, `the installer must not refuse the stale both-copies state — the valued-line gate refuses at launch: ${r.stderr}`);
    assert.match(r.stderr, /GH_TOKEN still carries a value in .*\.env/);
    assert.match(r.stderr, /move the value to .*forwards\.env and leave the name-only GH_TOKEN= line/);
    assert.ok(!r.stderr.includes("github_pat_e2e"), "the stale value is never echoed");
  });
});
