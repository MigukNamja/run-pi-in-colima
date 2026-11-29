import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HASH_FILE, RUNNER } from "../launcherfixture.mjs";
import { dockerLog, launch, npxLog, refusalLine, rmFixtureSync, sandbox, scrubbed } from "./keygate-helpers.mjs";

const SCRIPTS = ["afk.sh", "tui.sh"];

for (const script of SCRIPTS) {
  test(`valid keys → ${script} passes the gate and execs the runner (no build)`, () => {
    const dir = sandbox(null);
    try {
      const r = launch(dir, script);
      assert.equal(r.status, 0, `expected launch, got rc=${r.status}; stderr: ${r.stderr}`);
      assert.ok(!refusalLine(r), "no refusal on a valid .env");
      assert.deepEqual(npxLog(dir), RUNNER[script], "the runner is exec'd; the build is never invoked");
    } finally {
      rmFixtureSync(dir);
    }
  });

  test(`#126: an absent .env is FINE since #357 — the store is the one source, ${script} execs`, () => {
    const dir = sandbox(null);
    try {
      assert.ok(!existsSync(join(dir, ".sandcastle", ".env")), "the fixture ships no .env at all");
      const r = launch(dir, script);
      assert.equal(r.status, 0, `${script} must launch with no .env (the store's forwards.env is the one manifest): ${r.stderr}`);
      assert.ok(!refusalLine(r), "no refusal for a store-only launch");
      assert.deepEqual(npxLog(dir), RUNNER[script], "the runner is exec'd");
    } finally {
      rmFixtureSync(dir);
    }
  });

  test(`#126: a non-0600 .env (the user's stray file) still refuses the launch at ${script} (was warn-only, #114)`, () => {
    const dir = sandbox("GH_TOKEN=\n");
    try {
      chmodSync(join(dir, ".sandcastle", ".env"), 0o644);
      const r = launch(dir, script);
      assert.equal(r.status, 1, `${script} must refuse a world-readable .env; stderr: ${r.stderr}`);
      const line = refusalLine(r);
      assert.match(line, /^ERROR: /, `${script}'s refusal comes from the module's rendering`);
      assert.match(line, /is not 0600 — chmod 600/, "the refusal must name the rule and the fix");
      assert.ok(!r.stderr.includes("sk_valid_key") && !r.stdout.includes("sk_valid_key"), "the value must never be echoed");
      assert.deepEqual(npxLog(dir), [], "no build, no run — the refusal is pre-flight");
    } finally {
      rmFixtureSync(dir);
    }
  });
}

test("#357: a stray .env from the pre-#357 era is the user's file — names-only lines pass", () => {
  const dir = sandbox("GH_TOKEN=\nTAILSCALE_AUTHKEY=\n");
  try {
    const r = launch(dir, "afk.sh");
    assert.equal(r.status, 0, `a names-only .env must not refuse the launch: ${r.stderr}`);
    assert.ok(!refusalLine(r), "no refusal for the de-keyed legacy file");
    assert.deepEqual(npxLog(dir), RUNNER["afk.sh"], "the runner is exec'd");
  } finally {
    rmFixtureSync(dir);
  }
});

test("#126: the two launchers' 0600 refusals are word-identical (module-owned, cannot drift)", () => {
  const wording = (script) => {
    const dir = sandbox("GH_TOKEN=\n");
    try {
      chmodSync(join(dir, ".sandcastle", ".env"), 0o644);
      return scrubbed(launch(dir, script).stderr || "").split("\n").find((l) => l.includes("is not 0600"));
    } finally {
      rmFixtureSync(dir);
    }
  };
  const wa = wording("afk.sh");
  const wt = wording("tui.sh");
  assert.ok(wa && wt, "both launchers must refuse");
  assert.equal(wa.trim(), wt.trim(), "the wording lives only in the module");
});

test("#219/#357: missing TAILSCALE_AUTHKEY from the store's forwards.env refuses bin/tui.sh BEFORE any build — value never echoed", () => {
  const dir = sandbox(null, { forwards: "GH_TOKEN=ghp_valid_token\n" });
  try {
    writeFileSync(join(dir, ".sandcastle", HASH_FILE["tui.sh"]), "stale\n");
    const r = launch(dir, "tui.sh");
    assert.equal(r.status, 1, `expected refusal, got rc=${r.status}; stderr: ${r.stderr}`);
    const line = refusalLine(r);
    assert.ok(line, "refusal must go to stderr as an ERROR line");
    assert.match(line, /TAILSCALE_AUTHKEY is required for this launch but not supplied by .*forwards\.env/);
    assert.match(line, /add TAILSCALE_AUTHKEY=value to/);
    assert.match(line, /the one source of the value in proxy mode/);
    assert.match(line, /re-run/, "refusal must state the fix");
    assert.ok(!/^build /m.test(dockerLog(dir)), `the image build must never be invoked on a missing launcher key: ${dockerLog(dir)}`);
    assert.deepEqual(npxLog(dir), [], "the runner must never exec");
  } finally {
    rmFixtureSync(dir);
  }
});

test("#219/#357: the SAME forwards.env (GH_TOKEN only) launches bin/afk.sh — the key is required by the tui launcher alone (D5)", () => {
  const dir = sandbox(null, { forwards: "GH_TOKEN=ghp_valid_token\n" });
  try {
    const r = launch(dir, "afk.sh");
    assert.equal(r.status, 0, `afk.sh must launch without TAILSCALE_AUTHKEY: ${r.stderr}`);
    assert.ok(!r.stderr.includes("TAILSCALE_AUTHKEY"), "afk.sh must not mention the tui-scoped key");
    assert.deepEqual(npxLog(dir), RUNNER["afk.sh"], "the runner is exec'd; no refusal");
  } finally {
    rmFixtureSync(dir);
  }
});
