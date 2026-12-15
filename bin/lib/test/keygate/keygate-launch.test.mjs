import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync } from "node:fs";
import { join } from "node:path";
import { RUNNER } from "../launcherfixture.mjs";
import { launchScript, npxLog, refusalLine, rmFixtureSync, keygateSandbox, scrubbed } from "./keygate-helpers.mjs";

const SCRIPTS = ["afk.sh", "tui.sh"];

for (const script of SCRIPTS) {
  test(`valid keys → ${script} passes the gate and execs the runner (no build)`, () => {
    const dir = keygateSandbox(null);
    try {
      const r = launchScript(dir, script);
      assert.equal(r.status, 0, `expected launch, got rc=${r.status}; stderr: ${r.stderr}`);
      assert.ok(!refusalLine(r), "no refusal on a valid .env");
      assert.deepEqual(npxLog(dir), RUNNER[script], "the runner is exec'd; the build is never invoked");
    } finally {
      rmFixtureSync(dir);
    }
  });

  test(`#126: an absent .env is FINE since #357 — the store is the one source, ${script} execs`, () => {
    const dir = keygateSandbox(null);
    try {
      assert.ok(!existsSync(join(dir, ".sandcastle", ".env")), "the fixture ships no .env at all");
      const r = launchScript(dir, script);
      assert.equal(r.status, 0, `${script} must launch with no .env (the store's forwards.env is the one manifest): ${r.stderr}`);
      assert.ok(!refusalLine(r), "no refusal for a store-only launch");
      assert.deepEqual(npxLog(dir), RUNNER[script], "the runner is exec'd");
    } finally {
      rmFixtureSync(dir);
    }
  });

  test(`#126: a non-0600 .env (the user's stray file) still refuses the launch at ${script} (was warn-only, #114)`, () => {
    const dir = keygateSandbox("GH_TOKEN=\n");
    try {
      chmodSync(join(dir, ".sandcastle", ".env"), 0o644);
      const r = launchScript(dir, script);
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
  const dir = keygateSandbox("GH_TOKEN=\n");
  try {
    const r = launchScript(dir, "afk.sh");
    assert.equal(r.status, 0, `a names-only .env must not refuse the launch: ${r.stderr}`);
    assert.ok(!refusalLine(r), "no refusal for the de-keyed legacy file");
    assert.deepEqual(npxLog(dir), RUNNER["afk.sh"], "the runner is exec'd");
  } finally {
    rmFixtureSync(dir);
  }
});

test("#126: the two launchers' 0600 refusals are word-identical (module-owned, cannot drift)", () => {
  const wording = (script) => {
    const dir = keygateSandbox("GH_TOKEN=\n");
    try {
      chmodSync(join(dir, ".sandcastle", ".env"), 0o644);
      return scrubbed(launchScript(dir, script).stderr || "").split("\n").find((l) => l.includes("is not 0600"));
    } finally {
      rmFixtureSync(dir);
    }
  };
  const wa = wording("afk.sh");
  const wt = wording("tui.sh");
  assert.ok(wa && wt, "both launchers must refuse");
  assert.equal(wa.trim(), wt.trim(), "the wording lives only in the module");
});

test("#1332: GH_TOKEN-only forwards launch bin/tui.sh — no Tailscale credential is required or named", () => {
  const dir = keygateSandbox(null, { forwards: "GH_TOKEN=ghp_valid_token\n" });
  try {
    const r = launchScript(dir, "tui.sh");
    assert.equal(r.status, 0, `tui.sh must launch on GH_TOKEN-only forwards: ${r.stderr}`);
    assert.ok(!refusalLine(r), "no refusal once the retired Tailscale gate is gone");
    assert.ok(!r.stderr.includes("TAILSCALE_AUTHKEY") && !r.stdout.includes("TAILSCALE_AUTHKEY"), "the launch must not mention the retired Tailscale credential");
    assert.deepEqual(npxLog(dir), RUNNER["tui.sh"], "the runner is exec'd; the build is never invoked");
  } finally {
    rmFixtureSync(dir);
  }
});

test("#1332: the SAME forwards.env (GH_TOKEN only) launches bin/afk.sh, and neither launcher names a Tailscale credential", () => {
  const dir = keygateSandbox(null, { forwards: "GH_TOKEN=ghp_valid_token\n" });
  try {
    const r = launchScript(dir, "afk.sh");
    assert.equal(r.status, 0, `afk.sh must launch on GH_TOKEN-only forwards: ${r.stderr}`);
    assert.ok(!r.stderr.includes("TAILSCALE_AUTHKEY") && !r.stdout.includes("TAILSCALE_AUTHKEY"), "afk.sh must not mention the retired Tailscale credential");
    assert.deepEqual(npxLog(dir), RUNNER["afk.sh"], "the runner is exec'd; no refusal");
  } finally {
    rmFixtureSync(dir);
  }
});
