/**
 * #347/#337 stage 2: the supply gate (declared names, lazy extraction,
 * ambient-only silence) and the valued gate (migration remedy, both-copies
 * refusal, off-vocabulary refusals, names-only pass).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LIB, runLib, withForwardsFixture, withProxyFixture } from "./envcheck-helpers.mjs";

test("#347: a name-only declared name supplied on the forwardable vocabulary passes the supply gate", () => {
  withForwardsFixture(({ envf, fwd }) => {
    writeFileSync(envf, "GH_TOKEN=\n");
    writeFileSync(fwd, "GH_TOKEN=github_pat_e2e\n");
    chmodSync(fwd, 0o600);
    const r = runLib(`env_check_forward_names "${envf}" "${fwd}"`);
    assert.equal(r.status, 0, r.stderr);
  });
});

test("#347: a name-only declared name supplied OFF the vocabulary dies and names the deliberate-vocabulary remedy", () => {
  withForwardsFixture(({ envf, fwd }) => {
    writeFileSync(envf, "ZZPROBE_EXTRA=\n");
    writeFileSync(fwd, "GH_TOKEN=github_pat_e2e\nZZPROBE_EXTRA=supplied\n");
    chmodSync(fwd, 0o600);
    const r = runLib(`env_check_forward_names "${envf}" "${fwd}"`);
    assert.equal(r.status, 1, "an off-vocabulary supply is the #347 pass-then-discard hole — the gate must refuse");
    assert.match(r.stderr, /ZZPROBE_EXTRA/);
    assert.match(r.stderr, /not on the forwardable vocabulary/);
    assert.match(r.stderr, /FORWARDABLE_NAMES/);
    assert.match(r.stderr, /or remove both lines/);
    assert.match(r.stderr, /GH_TOKEN OBSIDIAN_API_KEY/, "the refusal lists the current vocabulary, the retired name absent");
  }, { env: "GH_TOKEN=\n" });
});

test("#347: the unsupplied path never demands the vocabulary — extraction is lazy", () => {
  withProxyFixture(({ repo, home, envf }) => {
    rmSync(join(repo, ".sandcastle", "forwards.mjs"), { force: true });
    writeFileSync(envf, "GH_TOKEN=\n");
    const fwd = join(home, ".sandcastle-secrets", "forwards.env");
    writeFileSync(fwd, "SOMETHING_ELSE=x\n");
    chmodSync(fwd, 0o600);
    assert.ok(!existsSync(join(repo, ".sandcastle", "forwards.mjs")), "the fixture ships no forwards.mjs — extraction must not run");
    const r = runLib(`env_check_forward_names "${envf}" "${fwd}"`);
    assert.equal(r.status, 1, "declared-but-unsupplied still refuses (#337)");
    assert.match(r.stderr, /no supply path/);
    assert.doesNotMatch(r.stderr, /forwardable vocabulary/, "the vocabulary file is absent — a lazy gate must not demand it here");
  }, { env: "GH_TOKEN=\n" });
});

test("#347: the supply gate evaluates declared manifest names only — an off-vocabulary forwards line with no declared counterpart is never scanned (accepted residual: loadForwards drops it runner-side)", () => {
  withForwardsFixture(({ envf, fwd }) => {
    writeFileSync(envf, "GH_TOKEN=\n");
    writeFileSync(fwd, "GH_TOKEN=github_pat_e2e\nZZORPHAN=never-shipped\n");
    chmodSync(fwd, 0o600);
    const r = runLib(`env_check_forward_names "${envf}" "${fwd}"`);
    assert.equal(r.status, 0, r.stderr);
  });
});

test("#347: the supply gate never scans ambient-only names — a host that declares nothing launches", () => {
  withForwardsFixture(({ envf, fwd }) => {
    writeFileSync(envf, "");
    writeFileSync(fwd, "GH_TOKEN=github_pat_e2e\n");
    chmodSync(fwd, 0o600);
    const r = spawnSync("bash", ["-c", `source "$LIB" || exit 9\nZZAMBIENT=ambient env_check_forward_names "${envf}" "${fwd}"`, "run"], {
      encoding: "utf8", env: { ...process.env, LIB },
    });
    assert.equal(r.status, 0, r.stderr);
  }, { env: "" });
});

test("#347: a valued non-provider line with no forward supply dies in proxy mode and names the migration", () => {
  withForwardsFixture(({ envf, fwd }) => {
    writeFileSync(envf, "GH_TOKEN=github_pat_e2e\n");
    writeFileSync(fwd, "GH_TOKEN=github_pat_e2e\nOBSIDIAN_API_KEY=obs-e2e\n");
    chmodSync(fwd, 0o600);
    const r = runLib(`env_refuse_proxy_valued_nonprovider_entries "${envf}" "${fwd}"`);
    assert.equal(r.status, 1, "a valued line is a second source for a store value — names-only proxy mode refuses it");
    assert.match(r.stderr, /valued non-provider/);
    assert.match(r.stderr, /Move the value to/);
    assert.match(r.stderr, /or delete the line/);
  });
});

test("#337 stage 2: the both-copies posture is refused — valued on-vocabulary AND supplied by forwards.env dies (the store is the one source)", () => {
  withForwardsFixture(({ envf, fwd }) => {
    writeFileSync(envf, "GH_TOKEN=github_pat_e2e\n");
    writeFileSync(fwd, "GH_TOKEN=github_pat_e2e\n");
    chmodSync(fwd, 0o600);
    const r = runLib(`env_refuse_proxy_valued_nonprovider_entries "${envf}" "${fwd}"`);
    assert.equal(r.status, 1, "the stage-1 tolerance is dropped — a valued .env line refuses even when the forward supplies the same name");
    assert.match(r.stderr, /valued non-provider/);
    assert.match(r.stderr, /GH_TOKEN/);
    assert.match(r.stderr, /Move the value to/);
    assert.match(r.stderr, /or delete the line/);
    assert.ok(!r.stderr.includes("github_pat_e2e"), "the value is never echoed");
  });
});

test("#347: a valued on-vocabulary line NOT supplied by forwards.env still dies (a stray shadow value, supply never rescues it)", () => {
  withForwardsFixture(({ envf, fwd }) => {
    writeFileSync(envf, "GH_TOKEN=shadow-value\n");
    writeFileSync(fwd, "OBSIDIAN_API_KEY=obs-e2e\n");
    chmodSync(fwd, 0o600);
    const r = runLib(`env_refuse_proxy_valued_nonprovider_entries "${envf}" "${fwd}"`);
    assert.equal(r.status, 1, "a valued vocabulary name without a forward supply is exactly the re-paste drift — refuse");
    assert.match(r.stderr, /GH_TOKEN/);
  });
});

test("#347: a valued OFF-vocabulary line dies even when supplied — the remedy names the vocabulary change", () => {
  withForwardsFixture(({ envf, fwd }) => {
    writeFileSync(envf, "ZZPROBE_CANARY=seed\n");
    writeFileSync(fwd, "GH_TOKEN=github_pat_e2e\nZZPROBE_CANARY=seed\n");
    chmodSync(fwd, 0o600);
    const r = runLib(`env_refuse_proxy_valued_nonprovider_entries "${envf}" "${fwd}"`);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /ZZPROBE_CANARY/);
    assert.match(r.stderr, /FORWARDABLE_NAMES/);
  });
});

test("#347: a names-only .env passes the valued gate — the manifest is the only surface, ambient vars are invisible", () => {
  withForwardsFixture(({ envf, fwd }) => {
    writeFileSync(envf, "GH_TOKEN=\nOBSIDIAN_API_KEY=\n");
    writeFileSync(fwd, "GH_TOKEN=github_pat_e2e\n");
    chmodSync(fwd, 0o600);
    const r = spawnSync("bash", ["-c", `source "$LIB" || exit 9\nZZAMBIENT=ambient env_refuse_proxy_valued_nonprovider_entries "${envf}" "${fwd}"`, "run"], {
      encoding: "utf8", env: { ...process.env, LIB },
    });
    assert.equal(r.status, 0, r.stderr);
  });
});

test("#347: valued provider-named lines stay the provider gate's business — the valued gate skips them", () => {
  withForwardsFixture(({ envf, fwd }) => {
    writeFileSync(envf, "GREENPT_API_KEY=sk-store-e2e\n");
    writeFileSync(fwd, "GH_TOKEN=github_pat_e2e\n");
    chmodSync(fwd, 0o600);
    const r = runLib(`env_refuse_proxy_valued_nonprovider_entries "${envf}" "${fwd}" GREENPT_API_KEY`);
    assert.equal(r.status, 0, r.stderr);
  });
});
