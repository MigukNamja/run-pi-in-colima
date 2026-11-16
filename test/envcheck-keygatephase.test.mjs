/**
 * #334 run-4: phase_key_gate's proxy branch (store-valid + keys-present,
 * the D1 refusal, the forwards.env GH_TOKEN demand, the no-store warn-and-
 * continue) and the custody-following scope advisory.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { KEYGATE, KEYGATE_PRELUDE, runKeyGatePhase, withProxyFixture } from "./envcheck-helpers.mjs";

test("#334 run-4: phase_key_gate passes in proxy mode — store valid + keys present, provider .env demand skipped, forwards GH_TOKEN required", () => {
  withProxyFixture(({ repo, envf, staged, home }) => {
    const before = readFileSync(staged, "utf8");
    const r = runKeyGatePhase(repo, home);
    assert.equal(r.status, 0, `phase_key_gate refused in proxy mode: ${r.stderr}`);
    assert.match(r.stdout, /proxy mode \(ADR-0020\): provider values live in the store/, "the proxy-mode info line names the store ownership (reprovision 4/4 greps it)");
    assert.ok(!r.stdout.includes("provider key(s) missing"), "the .env provider-key demand must not fire in proxy mode");
    assert.equal(readFileSync(staged, "utf8"), before, "the key gate never writes");
    assert.ok(readFileSync(envf, "utf8").includes("GH_TOKEN="), ".env untouched");
  });
});

test("#334 run-4: phase_key_gate dies in proxy mode when the store lacks a key — names the store path + the migrate remedy", () => {
  withProxyFixture(({ repo, home }) => {
    const r = spawnSync("bash", ["-c", [
      KEYGATE_PRELUDE,
      `source ${JSON.stringify(KEYGATE)} || exit 9`,
      `REPO=${JSON.stringify(repo)}`,
      "MODEL=greenpt/glm-test",
      "MODEL_EXPLICIT=1",
      "THINKING=medium",
      "phase_key_gate",
    ].join("\n"), "run"], { encoding: "utf8", env: { ...process.env, HOME: home } });
    assert.equal(r.status, 0, r.stderr);
  });
  withProxyFixture(({ repo, home, staged }) => {
    const before = readFileSync(staged, "utf8");
    const r = spawnSync("bash", ["-c", [
      KEYGATE_PRELUDE,
      `source ${JSON.stringify(KEYGATE)} || exit 9`,
      `REPO=${JSON.stringify(repo)}`,
      "MODEL=greenpt/glm-test",
      "MODEL_EXPLICIT=1",
      "THINKING=medium",
      `printf '' > ${JSON.stringify(join(home, ".sandcastle-secrets", "provider-keys.env"))}`,
      "phase_key_gate",
    ].join("\n"), "run"], { encoding: "utf8", env: { ...process.env, HOME: home } });
    assert.equal(r.status, 1, "an empty provider-keys.env must die");
    assert.match(r.stderr, /credential-proxy store at .* is missing one or more provider keys \(GREENPT_API_KEY\)/, "the die names the store path and the missing key");
    assert.match(r.stderr, /paste the missing key\(s\) into .*provider-keys\.env as KEY=value unquoted/, "the die names the honest remedy (the store file is the user's 0600 file; migrate cannot restore a lost key)");
    assert.ok(!r.stderr.includes("sk-store-e2e"), "the store value is never echoed");
    assert.equal(readFileSync(staged, "utf8"), before, "the key gate never writes");
  });
});

test("#334 run-4: phase_key_gate's proxy branch runs the D1 refusal — a pasted provider line in .env dies at install time, closing the contradiction", () => {
  withProxyFixture(({ repo, envf, home }) => {
    writeFileSync(envf, "GH_TOKEN=github_pat_e2e\nGREENPT_API_KEY=sk-pasted\n");
    chmodSync(envf, 0o600);
    const r = runKeyGatePhase(repo, home);
    assert.equal(r.status, 1, "a pasted provider key line must be refused at install time");
    assert.match(r.stderr, /credential-proxy gate: .*provider key line/, "the D1 refusal fires from the installer's proxy branch");
    assert.ok(!r.stderr.includes("sk-pasted"), "the pasted value is never echoed");
  });
});

test("#334 run-4: phase_key_gate's proxy branch requires forwards.env GH_TOKEN — the installer is a superset of the launcher", () => {
  withProxyFixture(
    ({ repo, home }) => {
      const r = spawnSync("bash", ["-c", [
        `source ${JSON.stringify(KEYGATE)} || exit 9`,
        `REPO=${JSON.stringify(repo)}`,
        "MODEL=greenpt/glm-test",
        "MODEL_EXPLICIT=1",
        "THINKING=medium",
        `rm -f ${JSON.stringify(join(home, ".sandcastle-secrets", "forwards.env"))}`,
        "phase_key_gate",
      ].join("\n"), "run"], { encoding: "utf8", env: { ...process.env, HOME: home } });
      assert.equal(r.status, 1, "forwards.env GH_TOKEN missing must die at install time");
      assert.match(r.stderr, /forwards\.env/, "the die names forwards.env");
    },
    { forwards: null },
  );
});

test("#334/#357: phase_key_gate warns-and-continues when no store is live — provisioning ships, launching does not", () => {
  withProxyFixture(({ repo, home, staged, envf }) => {
    rmSync(join(home, ".sandcastle-secrets"), { recursive: true, force: true });
    const before = readFileSync(staged, "utf8");
    const r = runKeyGatePhase(repo, home);
    assert.equal(r.status, 0, `the key gate must not refuse a store-absent host (fail-open provision): ${r.stderr}`);
    assert.match(r.stdout, /no credential-proxy store at .* — the store is the one credential source \(ADR-0020\); provisioning continues, launching does not\./);
    assert.match(r.stdout, /bin\/bootstrap-store\.sh/, "the fresh-host remedy is named");
    assert.match(r.stdout, /bin\/migrate-proxy-stage1\.sh/, "the legacy-.env remedy is named");
    assert.match(r.stdout, /bin\/tui\.sh \/ bin\/afk\.sh refuse to launch until it is live/, "the fail-closed launch boundary is named");
    assert.match(r.stdout, /key check OK: the credential-proxy store holds the credentials/, "the closing line prints on the store-absent path too");
    assert.equal(readFileSync(staged, "utf8"), before, "the key gate never writes models.json");
    assert.ok(!existsSync(join(repo, ".sandcastle", ".env.example")), "#357: no .env.example is written");
  });
});

test("#337/#357: the scope advisory follows custody — the account-wide warn reads the store's forwards.env (the only custody source since #357)", () => {
  withProxyFixture(({ repo, envf, home }) => {
    const storeDir = join(home, ".sandcastle-secrets");
    writeFileSync(join(storeDir, "forwards.env"), `GH_TOKEN=${"gh" + "o_A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"}\n`);
    chmodSync(join(storeDir, "forwards.env"), 0o600);
    writeFileSync(envf, "GH_TOKEN=\n");
    chmodSync(envf, 0o600);
    const r = runKeyGatePhase(repo, home);
    assert.equal(r.status, 0, `proxy mode must pass the key gate on a supplied forward: ${r.stderr}`);
    assert.match(r.stderr, /ACCOUNT-WIDE/, "the scope advisory survives the de-key — it reads the custody source, not .env");
    assert.match(r.stderr, /paste it into the store's forwards\.env as GH_TOKEN/, "the remedy names the store's forwards.env");
    assert.ok(!r.stderr.includes("A1b2C3d4E5f6"), "the token value is never echoed");
  });
  withProxyFixture(({ repo, envf, home }) => {
    const r = runKeyGatePhase(repo, home);
    assert.equal(r.status, 0, `a no-GH_TOKEN forward on a store-absent host still warns-and-continues: ${r.stderr}`);
    assert.match(r.stdout, /no credential-proxy store at/, "the store-absent posture is reported, not the token");
    assert.ok(!r.stderr.includes("ACCOUNT-WIDE"), "the account-wide advisory never fires without custody to read");
  }, { store: null, env: `GREENPT_API_KEY=skv\nGH_TOKEN=\n` });
});

test("#683: the store's stale keys are reported and left — a live key no copied provider declares is named, the store stays byte-identical", () => {
  withProxyFixture(({ repo, home }) => {
    const storef = join(home, ".sandcastle-secrets", "provider-keys.env");
    const before = readFileSync(storef);
    const r = runKeyGatePhase(repo, home);
    assert.equal(r.status, 0, `the store-side report must not refuse: ${r.stderr}`);
    assert.match(r.stderr, /WARNING: OLD_API_KEY is in .*provider-keys\.env but no copied provider declares it — left as-is; remove the line if the provider is gone for good\./);
    assert.ok(!r.stderr.includes("GREENPT_API_KEY is in"), "a declared key is never reported");
    assert.ok(readFileSync(storef).equals(before), "the store is byte-identical — reported and left, never written to");
  }, { store: { "GREENPT_API_KEY": "sk-store-e2e", "OLD_API_KEY": "sk-old-live" } });
  withProxyFixture(({ repo, home }) => {
    const r = runKeyGatePhase(repo, home);
    assert.equal(r.status, 0, `a declared-only store stays green: ${r.stderr}`);
    assert.ok(!`${r.stdout}${r.stderr}`.includes("no copied provider declares it"), "a store holding only declared keys stays silent");
  });
  withProxyFixture(({ repo, home }) => {
    const r = runKeyGatePhase(repo, home);
    assert.equal(r.status, 0, `a store-absent host stays green: ${r.stderr}`);
    assert.ok(!`${r.stdout}${r.stderr}`.includes("no copied provider declares it"), "a missing store file stays silent");
  }, { store: null });
});
