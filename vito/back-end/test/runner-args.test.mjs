import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PI_FLAGS, STEP_WRAP_PATH, buildStepRunArgs, stepContainerName } from "../src/runner/runner-args.mjs";
import { MountRefusal } from "../src/runner/runner-mountguard.mjs";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "runner-args-"));
  const dirs = { clone: join(root, "run", "clone"), sess: join(root, "run", "sess"), tmp: join(root, "tmp") };
  for (const d of Object.values(dirs)) mkdirSync(d, { recursive: true });
  const token = join(dirs.tmp, "vito-steward-host-token");
  writeFileSync(token, "secret");
  const models = join(root, "models.json");
  writeFileSync(models, "{}");
  const base = { runId: "r1", image: "img:1", network: "rpi-proxy-abc", cloneDir: dirs.clone, sessionDir: dirs.sess, modelsJson: models, uid: 501, gid: 20, hostOnlyPaths: [token] };
  return { root, dirs, token, base };
}

const flagAfter = (args, flag) => args[args.indexOf(flag) + 1];

test("#1045 the step container runs pi in rpc mode with minimal resources on the per-run proxy network", () => {
  const { base } = fixture();
  const args = buildStepRunArgs({ ...base, model: "p/m", env: { VITO_AGENT_GATEWAY_URL: "http://llmproxy:4410", VITO_AGENT_GATEWAY_TOKEN: "t" } });
  assert.equal(flagAfter(args, "--name"), stepContainerName("r1"));
  assert.equal(flagAfter(args, "--network"), "rpi-proxy-abc");
  assert.equal(flagAfter(args, "--entrypoint"), "sh");
  assert.deepEqual(args.slice(args.indexOf("img:1") + 1), [STEP_WRAP_PATH, ...PI_FLAGS, "--model", "p/m"]);
  for (const f of ["--no-extensions", "--no-skills", "--no-mcp", "--no-prompt-templates", "--no-themes"]) assert.ok(PI_FLAGS.includes(f), f);
  assert.equal(flagAfter(args, "--user"), "501:20");
  assert.equal(flagAfter(args, "--cap-drop"), "ALL");
  assert.ok(args.includes("--read-only") && args.includes("no-new-privileges"));
  assert.ok(!args.includes("--privileged") && !args.includes("--network=host"));
});

test("#1045 the only mounts are the clone and session dir writable, models.json and the wrapper read-only", () => {
  const { base } = fixture();
  const vols = buildStepRunArgs(base).flatMap((a, i, all) => (all[i - 1] === "-v" ? [a] : []));
  assert.equal(vols.length, 4);
  assert.ok(vols[0].endsWith(":/work") && vols[1].endsWith(":/sess") && vols[2].endsWith("/.pi/agent/models.json:ro") && vols[3].endsWith(`${STEP_WRAP_PATH}:ro`));
});

test("#1045 only the gateway url and token cross into the container env, never a credential", () => {
  const { base } = fixture();
  assert.throws(() => buildStepRunArgs({ ...base, env: { GH_TOKEN: "x" } }), /allowlist/);
  assert.throws(() => buildStepRunArgs({ ...base, env: { ANTHROPIC_API_KEY: "x" } }), /allowlist/);
  const envs = buildStepRunArgs({ ...base, env: { VITO_AGENT_GATEWAY_TOKEN: "t" } }).flatMap((a, i, all) => (all[i - 1] === "-e" ? [a.split("=")[0]] : []));
  assert.ok(envs.every((n) => ["HOME", "GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0", "VITO_AGENT_GATEWAY_TOKEN"].includes(n)), envs.join());
});

test("#1045 a network that is not a per-run proxy network is refused", () => {
  const { base } = fixture();
  for (const network of ["host", "bridge", "none", "", undefined]) assert.throws(() => buildStepRunArgs({ ...base, network }), /per-run proxy network/, String(network));
});

test("#1045 a mount that is, contains or sits inside the host-token file is refused, symlinks included", () => {
  const { base, root, dirs, token } = fixture();
  const link = join(root, "link");
  symlinkSync(dirs.tmp, link);
  const cases = [
    { sessionDir: token },
    { cloneDir: dirs.tmp },
    { cloneDir: root },
    { cloneDir: link },
    { sessionDir: join(link, "..", "tmp") + "/" },
  ];
  for (const c of cases) assert.throws(() => buildStepRunArgs({ ...base, ...c }), MountRefusal, JSON.stringify(c));
  assert.throws(() => buildStepRunArgs({ ...base, cloneDir: join(dirs.tmp, "vito-steward-host-token", "x") }), MountRefusal);
});

test("#1045 an unsafe run id or missing identity is refused", () => {
  const { base } = fixture();
  assert.throws(() => buildStepRunArgs({ ...base, runId: "../x" }), /container-name safe/);
  assert.throws(() => buildStepRunArgs({ ...base, uid: undefined }), /uid/);
});
