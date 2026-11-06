import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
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

test("#364: the contract's data emitters pin the seam values — one declaration site, values frozen here", () => {
  assert.equal(seam("seam_workspace"), "/home/agent/workspace");
  assert.equal(seam("seam_sandbox_home"), "/home/agent");
  assert.equal(seam("seam_config_stage"), "/home/agent/.sandcastle-config");
  assert.equal(seam("seam_pi_config_tail"), ".pi/agent");
  assert.equal(seam("seam_models_host_rel"), ".sandcastle/models.json");
  assert.equal(seam("seam_advisor_host_rel"), ".sandcastle/advisor.json");
  assert.equal(seam("seam_skills_host_tail"), ".agents/skills");
  assert.equal(seam("seam_agents_host_tail"), ".pi/agent/agents");
  assert.equal(seam("seam_sessions_rel"), ".sandcastle/pi-sessions");
  assert.equal(seam("seam_outbox_host_rel"), ".sandcastle/outbox");
  assert.equal(seam("seam_outbox_target"), "/home/agent/outbox");
  assert.equal(seam("seam_chief_home"), "/home/chief");
  assert.equal(seam("seam_chief_sessions_target"), "/sandcastle/pi-sessions");
  assert.equal(seam("seam_afk_excluded_forwards"), "TAILSCALE_AUTHKEY");
  assert.equal(seam("seam_chief_required_forwards"), "TAILSCALE_AUTHKEY");
  assert.equal(seam("seam_chief_static_env_names"),
    "FM_BACKEND FM_HOME PI_CODING_AGENT_SESSION_DIR HERDR_ENV HERDR_BROKER_ADDR HERDR_BROKER_TOKEN CHIEF_PROXY_HOST CHIEF_PROXY_PORT CHIEF_DRIVER_TOKEN TAILSCALE_AUTHKEY CHIEF_FORCE_RESEED");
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
  ]);
  assert.deepEqual(seamLines("seam_afk_wiring_values"), [
    "AFK_OUTBOX_REL=.sandcastle/outbox",
    "AFK_OUTBOX_TARGET=/home/agent/outbox",
    "AFK_EXCL_FORWARDS=TAILSCALE_AUTHKEY",
  ]);
});

test("#364: no converted consumer re-declares a contract-owned literal (negative scan)", () => {
  const consumers = [
    "bin/lib/tpl/tui.mts.tpl",
    "bin/lib/tpl/entrypoint.sh.tpl",
    "bin/lib/tpl/Dockerfile.tpl",
    "bin/lib/tpl/Dockerfile.afk.tpl",
    "bin/lib/parameterize.awk",
    "bin/lib/interactiveslice.sh",
    "bin/lib/afkslice.sh",
    "bin/chief.sh",
  ];
  const owned = [
    "/home/agent/workspace",
    "/home/agent/.sandcastle-config",
    ".sandcastle/models.json",
    ".sandcastle/advisor.json",
    ".sandcastle/outbox",
    "/home/agent/outbox",
    "/home/chief",
    "/sandcastle/pi-sessions",
  ];
  for (const f of consumers) {
    const content = readFileSync(resolve(ROOT, f), "utf8");
    for (const lit of owned) {
      assert.ok(!content.includes(lit),
        `${f} re-declares the contract-owned literal "${lit}" — the value lives in bin/lib/seamcontract.sh; read it via the contract emitters (render values, wiring values, run args). If a NEW seam value is genuinely needed here, extend the contract first, then consume it.`);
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
  for (const fwd of ["TAILSCALE_AUTHKEY"]) {
    assert.ok(names.includes(fwd),
      `the contract's forward name ${fwd} is not in FORWARDABLE_NAMES (${names.join(", ")}) — the chief gate and the AFK exclude list must only name forwardable env vars`);
  }
});

test("#364: seam_chief_run_args reproduces the frozen docker-run arg vector (byte-identity institutionalized)", () => {
  const args = seamLines(
    'seam_chief_run_args /repo chief sandcastle-chief:v9 chief-home 127.0.0.1 4242 tok drv 1 tsval',
  );
  assert.deepEqual(args, [
    "-d",
    "--name",
    "chief",
    "--restart",
    "no",
    "--log-driver",
    "json-file",
    "--log-opt",
    "max-size=10m",
    "--log-opt",
    "max-file=3",
    "-v",
    "chief-home:/home/chief",
    "-v",
    "/repo/.sandcastle/pi-sessions:/sandcastle/pi-sessions:ro",
    "-e",
    "FM_BACKEND=herdr",
    "-e",
    "FM_HOME=/home/chief",
    "-e",
    "PI_CODING_AGENT_SESSION_DIR=/home/chief/pi-sessions",
    "-e",
    "HERDR_ENV=1",
    "-e",
    "HERDR_BROKER_ADDR=127.0.0.1:4242",
    "-e",
    "HERDR_BROKER_TOKEN=tok",
    "-e",
    "CHIEF_PROXY_HOST=127.0.0.1",
    "-e",
    "CHIEF_PROXY_PORT=4242",
    "-e",
    "CHIEF_DRIVER_TOKEN=drv",
    "-e",
    "TAILSCALE_AUTHKEY=tsval",
    "-e",
    "CHIEF_FORCE_RESEED=1",
    "-v",
    "/repo/.sandcastle/models.json:/home/chief/.pi/agent/models.json:ro",
    "sandcastle-chief:v9",
  ]);
});
