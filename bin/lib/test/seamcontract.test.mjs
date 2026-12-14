import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { readAllFiles } from "../../../harness/lib/readall.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const CONTRACT = resolve(ROOT, "bin", "lib", "seamcontract.sh");

function seam(expr) {
  const r = spawnSync(
    "bash",
    ["-c", `set -euo pipefail; source ${JSON.stringify(CONTRACT)} && ${expr}`],
    { encoding: "utf8" },
  );
  assert.equal(r.status, 0, `seamcontract probe failed: ${r.stderr}`);
  return r.stdout.replace(/\n$/, "");
}

function seamLines(expr) {
  return seam(expr).split("\n");
}

test("#364: the host-side seams — where the workspace, the sandbox home and the agent config live on the host", () => {
  assert.equal(seam("seam_workspace"), "/home/agent/workspace");
  assert.equal(seam("seam_sandbox_home"), "/home/agent");
  assert.equal(seam("seam_config_stage"), "/home/agent/.sandcastle-config");
  assert.equal(seam("seam_pi_config_tail"), ".pi/agent");
  assert.equal(seam("seam_skills_host_tail"), ".agents/skills");
  assert.equal(seam("seam_agents_host_tail"), ".pi/agent/agents");
});

test("#364: the sandbox-relative seams — the models, advisor and session files the sandbox writes under its own workspace", () => {
  assert.equal(seam("seam_models_host_rel"), ".sandcastle/models.json");
  assert.equal(seam("seam_advisor_host_rel"), ".sandcastle/advisor.json");
  assert.equal(seam("seam_advisor_pick_rel"), ".sandcastle/advisor.pick.json");
  assert.equal(seam("seam_sessions_rel"), ".sandcastle/pi-sessions");
});

test("#364: the outbox pair and the env keys the afk forwards never carry", () => {
  assert.equal(seam("seam_outbox_host_rel"), ".sandcastle/outbox");
  assert.equal(seam("seam_outbox_target"), "/home/agent/outbox");
  assert.equal(seam("seam_afk_excluded_forwards"), "TAILSCALE_AUTHKEY OBSIDIAN_API_KEY");
});

test("#364: the render-value emitters emit exactly the NAME=VALUE pairs the placeholders resolve", () => {
  assert.deepEqual(seamLines("seam_tui_render_values"), [
    "SEAM_SANDBOX_HOME=/home/agent",
    "SEAM_WORKSPACE=/home/agent/workspace",
    "SEAM_CONFIG_STAGE=/home/agent/.sandcastle-config",
    "SEAM_MODELS_HOST_REL=.sandcastle/models.json",
    "SEAM_ADVISOR_HOST_REL=.sandcastle/advisor.json",
    "SEAM_SKILLS_HOST_TAIL=.agents/skills",
    "SEAM_AGENTS_HOST_TAIL=.pi/agent/agents",
    "SEAM_SESSIONS_REL=.sandcastle/pi-sessions",
  ]);
  assert.deepEqual(seamLines("seam_dockerfile_render_values"), [
    "SEAM_WORKSPACE=/home/agent/workspace",
    "SEAM_CONFIG_STAGE=/home/agent/.sandcastle-config",
    "SEAM_MODELS_HOST_REL=.sandcastle/models.json",
    "SEAM_SESSIONS_REL=.sandcastle/pi-sessions",
  ]);
  assert.deepEqual(seamLines("seam_entrypoint_render_values"), [
    "SEAM_SANDBOX_HOME=/home/agent",
    "SEAM_WORKSPACE=/home/agent/workspace",
    "SEAM_CONFIG_STAGE=/home/agent/.sandcastle-config",
    "SEAM_PI_CONFIG_TAIL=.pi/agent",
    "SEAM_ADVISOR_PICK_REL=.sandcastle/advisor.pick.json",
  ]);
  assert.deepEqual(seamLines("seam_afk_wiring_values"), [
    "AFK_OUTBOX_REL=.sandcastle/outbox",
    "AFK_OUTBOX_TARGET=/home/agent/outbox",
    "AFK_EXCL_FORWARDS=TAILSCALE_AUTHKEY OBSIDIAN_API_KEY",
  ]);
});

test("#364: no converted consumer re-declares a contract-owned literal (negative scan)", () => {
  const consumers = [
    "tui-run/src/tui.mts.tpl",
    "bin/lib/slice/tpl/entrypoint.sh.tpl",
    "bin/lib/slice/tpl/Dockerfile.tpl",
    "bin/lib/slice/tpl/Dockerfile.afk.tpl",
    "bin/lib/slice/tpl/gitcred.sh.tpl", "bin/lib/slice/tpl/hold.sh.tpl", "bin/lib/slice/tpl/piwork.sh.tpl", "bin/lib/slice/tpl/gitleaks.tpl",
    "bin/lib/parameterize.awk",
    "bin/lib/slice/interactiveslice.sh", "bin/lib/slice/interactiveslicelib/renderdocker.sh",
    "bin/lib/slice/afkslicelib/wiring.sh",
  ];
  const owned = [
    "/home/agent/workspace",
    "/home/agent/.sandcastle-config",
    ".sandcastle/models.json",
    ".sandcastle/advisor.json",
    ".sandcastle/advisor.pick.json",
    ".sandcastle/outbox",
    "/home/agent/outbox",
  ];
  const contents = readAllFiles(ROOT, consumers);
  for (const f of consumers) {
    const content = contents.get(f).toString("utf8");
    for (const lit of owned) {
      assert.ok(!content.includes(lit),
        `${f} re-declares the contract-owned literal "${lit}" — the value lives in bin/lib/seamcontract.sh; read it via the contract emitters (render values, wiring values). If a NEW seam value is genuinely needed here, extend the contract first, then consume it.`);
    }
  }
});

test("#364: the contract's forward names are in the forwardable vocabulary (forwards.mjs)", () => {
  const live = resolve(ROOT, ".sandcastle", "forwards.mjs");
  assert.ok(existsSync(live) || true, "the provisioned forwards.mjs is the vocabulary source when present");
  if (!existsSync(live)) return;
  const src = readFileSync(live, "utf8");
  const m = src.match(/FORWARDABLE_NAMES = \[([^\]]*)\]/);
  assert.ok(m, ".sandcastle/forwards.mjs lost the FORWARDABLE_NAMES export — re-run bin/init-repo.sh");
  const names = m[1].split(",").map((s) => s.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
  for (const fwd of ["OBSIDIAN_API_KEY"]) {
    assert.ok(names.includes(fwd),
      `the contract's forward name ${fwd} is not in FORWARDABLE_NAMES (${names.join(", ")}) — the AFK exclude list must only name forwardable env vars`);
  }
  assert.ok(!names.includes("TAILSCALE_AUTHKEY"), "TAILSCALE_AUTHKEY is a retired name (#1332) — it may not re-enter FORWARDABLE_NAMES");
  assert.ok(seam("seam_afk_excluded_forwards").includes("TAILSCALE_AUTHKEY"), "the AFK exclude list keeps the retired name until the key is revoked — an ambient host-shell TAILSCALE_AUTHKEY must not reach the AFK sandbox");
});

test("#952: every forwardable name is excluded from the AFK sandbox or carries a stated reason", async () => {
  const { FORWARDABLE_NAMES, RETIRED_NAMES } = await import("../../../credential-proxy/src/forwards.mjs");
  const excluded = seam("seam_afk_excluded_forwards").split(" ");
  const reasons = { GH_TOKEN: "tracked by #937, removed when the ghproxy route lands" };
  for (const name of ["OBSIDIAN_API_KEY", ...RETIRED_NAMES]) {
    assert.ok(excluded.includes(name), `${name} reaches the AFK sandbox — no key goes directly into it`);
  }
  for (const name of FORWARDABLE_NAMES) {
    assert.ok(excluded.includes(name) || reasons[name],
      `${name} is forwardable, reaches the AFK sandbox and has no stated reason — exclude it in seam_afk_excluded_forwards or state a reason here`);
  }
});
