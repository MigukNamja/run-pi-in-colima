
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const MODULE = resolve(ROOT, "bin", "lib", "afkslice.sh");
const SHIPMANIFEST = resolve(ROOT, "bin", "lib", "shipmanifest.sh");
const GOLDEN = resolve(ROOT, "test", "fixtures", "templates", "Dockerfile.afk.golden");
const TPL = resolve(ROOT, "bin", "lib", "tpl", "Dockerfile.afk.tpl");

const MODEL = "glm-5.3-flash";
const MODEL_REF = "greenpt/glm-5.3-flash";
const THINKING = "medium";
const IMAGE = "sandcastle:fixture-afk";
const KEYS = "GREENPT_API_KEY TENSORX_API_KEY";

const STOCK_MAIN = `import { run, pi } from "@earendil-works/pi-coding-agent";
import { z } from "zod";

// Blank template: customize this to build your own orchestration.
// Run this with: npx tsx .sandcastle/main.mts
// Or add to package.json scripts: "sandcastle": "npx tsx .sandcastle/main.mts"

export const template = true;

await run({
  agent: pi("${MODEL}"),
  sandbox: docker(),
  promptFile: "./.sandcastle/prompt.md",
});
`;

const EXPECTED_MAIN = `import { run, pi } from "@earendil-works/pi-coding-agent";
import { z } from "zod";
import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { startupGuard } from "./afklock.mjs";
import { runQueue } from "./afkqueue.mjs";
import { humanOnlySandbox } from "./humanonlymounts.mjs";
import { DEFAULT_STORE_DIR, startProxyLifecycle } from "./proxylifecycle.mjs";
import { loadForwards, planEnv } from "./forwards.mjs";
import { startVmGuard } from "./vmguard.mjs";

delete process.env.GREENPT_API_KEY;
delete process.env.TENSORX_API_KEY;
const AFK_GH_TOKEN = process.env.GH_TOKEN ?? "";
delete process.env.GH_TOKEN;
delete process.env.TAILSCALE_AUTHKEY;

if (!existsSync(".sandcastle/models.json")) {
  console.error("ERROR: .sandcastle/models.json missing — run bin/init-repo.sh to provision (it copies your host provider config into the repo).");
  process.exit(1);
}
const configMounts = [
  { hostPath: ".sandcastle/models.json", sandboxPath: "/home/agent/.sandcastle-config/models.json", readonly: true },
  ...(existsSync(".sandcastle/advisor.json")
    ? [{ hostPath: ".sandcastle/advisor.json", sandboxPath: "/home/agent/.sandcastle-config/advisor.json", readonly: true }]
    : []),
];

await startupGuard({ repoRoot: resolve(import.meta.dirname, "..") });


export const template = true;

const AFK_AGENT = pi(process.env.AFK_MODEL || "greenpt/glm-5.3-flash:medium");

const AFK_FORWARDS = await loadForwards({ exclude: ["TAILSCALE_AUTHKEY"] });
if (!Object.keys(AFK_FORWARDS).length) {
  console.error("ERROR: no forwards in the credential-proxy store (" + join(process.env.RPI_PROXY_STORE_DIR ?? DEFAULT_STORE_DIR, "forwards.env") + ") — the store is the one credential source (ADR-0020); run bin/bootstrap-store.sh (fresh host) or bin/migrate-proxy-stage1.sh (an old .sandcastle/.env), then re-run bin/afk.sh.");
  process.exit(1);
}
const AFK_PLAN = planEnv({
  declared: Object.keys(AFK_FORWARDS),
  forwards: AFK_FORWARDS,
  exclude: ["TAILSCALE_AUTHKEY"],
});
const PROXY = await startProxyLifecycle();
const VMGUARD_LOG = join(import.meta.dirname, "logs", "vmguard.log");
const vmGuard = startVmGuard({
  network: PROXY.network,
  logPath: VMGUARD_LOG,
  warn: (line: string) => console.error(\`WARNING: \${line}\`),
});
const AFK_AMBIENT_SNAPSHOT = { ...process.env };
for (const name of AFK_PLAN.toDelete) delete process.env[name];
let queueResult;
try {
  mkdirSync(resolve(import.meta.dirname, "..", ".sandcastle", "outbox"), { recursive: true });
  queueResult = await runQueue({
  repoRoot: resolve(import.meta.dirname, ".."),
  run,
  agent: AFK_AGENT,
  sandbox: humanOnlySandbox({ docker, tree: resolve(import.meta.dirname, ".."), imageName: "sandcastle:fixture-afk", mounts: [...configMounts, { hostPath: ".sandcastle/outbox", sandboxPath: "/home/agent/outbox" }], network: PROXY.network }),
  maxIterations: 20,
  ghToken: AFK_GH_TOKEN,
  env: AFK_PLAN.forwarded,
  });
} finally {
  vmGuard.stop();
  await PROXY.teardown();
  for (const name of AFK_PLAN.toDelete) {
    if (AFK_AMBIENT_SNAPSHOT[name] !== undefined) process.env[name] = AFK_AMBIENT_SNAPSHOT[name];
  }
}
process.exit(queueResult.exitCode);
`;

function fixtureRepo({ frontEnd = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "afkslice-"));
  mkdirSync(join(dir, ".sandcastle"), { recursive: true });
  mkdirSync(join(dir, "stock"), { recursive: true });
  mkdirSync(join(dir, "stub"), { recursive: true });
  if (frontEnd) {
    mkdirSync(join(dir, "vito", "front-end"), { recursive: true });
    writeFileSync(join(dir, "vito", "front-end", "package.json"), '{"name":"fixture-front-end"}\n');
    writeFileSync(join(dir, "vito", "front-end", "package-lock.json"), '{"lockfileVersion":3}\n');
  }
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "afkslice-fixture", version: "0.0.0", private: true }, null, 2) + "\n");
  writeFileSync(join(dir, "stock", "main.mts"), STOCK_MAIN);
  writeFileSync(join(dir, "stock", "prompt.md"), "work the queue\n");
  writeFileSync(join(dir, "stock", "Dockerfile"), "FROM node:22-bookworm\n");
  writeFileSync(join(dir, ".sandcastle", "models.json"), JSON.stringify({ providers: {} }, null, 2) + "\n");
  for (const name of ["docker", "gh"]) writeFileSync(join(dir, "stub", name), "#!/bin/sh\nexit 1\n");
  writeFileSync(join(dir, "stub", "pi"), "#!/bin/sh\necho 9.9.9\n");
  chmodSync(join(dir, "stub", "docker"), 0o755);
  chmodSync(join(dir, "stub", "gh"), 0o755);
  chmodSync(join(dir, "stub", "pi"), 0o755);
  const gi = spawnSync("git", ["init", "-q"], { cwd: dir });
  assert.equal(gi.status, 0,
    "the fixture must be a git repo — init-repo.sh refuses a non-git directory and the #279 comment-strip post-pass rides repoRoot(), so a non-git fixture no longer models the phase's contract");
  return dir;
}

function runPhase(repoDir) {
  const buckets = join(repoDir, "buckets.txt");
  const script = [
    "set -euo pipefail",
    `cd ${JSON.stringify(repoDir)}`,
    'die() { printf \'%s\\n\' "ERROR: $*" >&2; exit 9; }',
    'info() { :; }',
    'warn() { WARN_CALLS="$WARN_CALLS|$1"; }',
    'WARN_CALLS=""',
    'ENSURE_DI_CALLS=0',
    'ensure_dockerignore() { ENSURE_DI_CALLS=$((ENSURE_DI_CALLS+1)); }',
    'SECRET_GATE_CALLS=""',
    `SCRIPT_DIR=${JSON.stringify(resolve(ROOT, "bin"))}`,
    `MODEL=${JSON.stringify(MODEL)}`,
    `MODEL_REF=${JSON.stringify(MODEL_REF)}`,
    `THINKING=${JSON.stringify(THINKING)}`,
    `IMAGE_AFK=${JSON.stringify(IMAGE)}`,
    `PK_REQUIRED_LIST=${JSON.stringify(KEYS)}`,
    'TRACKER=github-issues',
    'SKIP_BUILD=1',
    'dockerignore_entries() { printf "%s\\n" "node_modules" ".git" ".sandcastle/.env"; }',
    `source ${JSON.stringify(MODULE)}`,
    'secret_literal_in() { SECRET_GATE_CALLS="$SECRET_GATE_CALLS|$1"; return 1; }',
    'phase_afk_slice stock afktmp',
    '{ printf "guard_pats=%s\\n" "${AFK_GUARD_PATS[*]}"; } > ' + JSON.stringify(buckets),
    '{ printf "secret_gate=%s\\n" "$SECRET_GATE_CALLS"; printf "ensure_di=%s\\n" "$ENSURE_DI_CALLS"; printf "warn_calls=%s\\n" "$WARN_CALLS"; } >> ' + JSON.stringify(buckets),
  ].join("\n");
  return { r: spawnSync("bash", ["-c", script], { encoding: "utf8", env: { ...process.env, PATH: `${join(repoDir, "stub")}:${process.env.PATH}` } }), buckets };
}

const readBucket = (txt, key) => {
  const line = txt.split("\n").find((l) => l.startsWith(key + "="));
  return line ? line.slice(key.length + 1) : "";
};

test("#127: Dockerfile.afk renders byte-identical to the frozen golden — the unification proof", () => {
  const repo = fixtureRepo();
  try {
    const { r } = runPhase(repo);
    assert.equal(r.status, 0, `phase must succeed offline: ${r.stderr}`);
    const df = readFileSync(join(repo, ".sandcastle", "Dockerfile.afk"));
    assert.ok(df.equals(readFileSync(GOLDEN)), "rendered Dockerfile.afk drifted from the frozen golden (the old inline assembly's output)");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("#611: a repo with no front end renders no front-end bake stage — the installer provisions it, so it cannot COPY a path the repo never had", () => {
  const repo = fixtureRepo({ frontEnd: false });
  try {
    const { r } = runPhase(repo);
    assert.equal(r.status, 0, `the phase must provision a front-end-less repo: ${r.stderr}`);
    const df = readFileSync(join(repo, ".sandcastle", "Dockerfile.afk"), "utf8");
    assert.doesNotMatch(df, /vito\/front-end/, "a front-end-less repo's Dockerfile must name no vito/front-end path — docker COPY fails the whole provisioning on a missing source");
    assert.doesNotMatch(df, /fe-bake|\.vito-front-end-lockfile-sha256/, "the bake stage's RUN, scratch dir and marker all leave with the stage");
    assert.match(df, /^RUN npm install -g @earendil-works\/pi-coding-agent@9\.9\.9$/m, "the rest of the render stands");
    assert.match(df, /^RUN mkdir -p \/home\/agent\/\.pi\/agent /m, "the instructions after the stage stand");
    assert.doesNotMatch(df, /__[A-Z_]+__/, "no placeholder may survive the front-end-less render");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("#127: the tpl renders to the golden through the frozen pin value (render path parity)", () => {
  const out = join(tmpdir(), "afkslice-parity-" + process.pid + ".rendered");
  const r = spawnSync(
    "bash",
    ["-c", `source ${JSON.stringify(resolve(ROOT, "bin", "lib", "render.sh"))} && source ${JSON.stringify(resolve(ROOT, "bin", "lib", "pimirror.sh"))} && source ${JSON.stringify(resolve(ROOT, "bin", "lib", "seamcontract.sh"))} && source ${JSON.stringify(resolve(ROOT, "bin", "lib", "imagebuild.sh"))} && render_template "${out.replace(/"/g, '\\\"')}" "${TPL.replace(/"/g, '\\\"')}" "PI_CLI_PKG=@earendil-works/pi-coding-agent@9.9.9" "GHFETCH_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(resolve(ROOT, "bin", "lib", "tpl", "ghfetch.sh.tpl"))})" "GITCRED_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(resolve(ROOT, "bin", "lib", "tpl", "gitcred.sh.tpl"))})" "FRONTEND_BAKE=$(frontend_bake_stage)" $(seam_dockerfile_render_values) && pimirror_stamp_append "${out.replace(/"/g, '\\\"')}" Dockerfile.afk.tpl "$PIMIRROR_TPL_SHA_DOCKERFILE_AFK"`],
    { encoding: "utf8" },
  );
  try {
    assert.equal(r.status, 0, `render failed: ${r.stderr}`);
    assert.ok(readFileSync(out).equals(readFileSync(GOLDEN)), "Dockerfile.afk.tpl rendered through the frozen pin must equal the golden");
  } finally {
    rmSync(out, { force: true });
  }
});

test("#159 fresh-repo init: the phase renders .sandcastle/entrypoint.sh itself before hashing/building with it", () => {
  const repo = fixtureRepo();
  try {
    const { r } = runPhase(repo);
    assert.equal(r.status, 0, `phase must succeed on a fresh repo (no pre-existing entrypoint.sh): ${r.stderr}`);
    const epi = join(repo, ".sandcastle", "entrypoint.sh");
    assert.ok(existsSync(epi), "the phase must render .sandcastle/entrypoint.sh (hash input + Dockerfile.afk COPY source)");
    const parity = join(tmpdir(), "afkslice-epi-parity-" + process.pid + ".rendered");
    const rr = spawnSync(
      "bash",
      ["-c", `source ${JSON.stringify(resolve(ROOT, "bin", "lib", "render.sh"))} && source ${JSON.stringify(resolve(ROOT, "bin", "lib", "seamcontract.sh"))} && render_template "${parity.replace(/"/g, '\\\"')}" "${resolve(ROOT, "bin", "lib", "tpl", "entrypoint.sh.tpl").replace(/"/g, '\\\"')}" $(seam_entrypoint_render_values)`],
      { encoding: "utf8" },
    );
    try {
      assert.equal(rr.status, 0, `entrypoint parity render failed: ${rr.stderr}`);
      assert.ok(readFileSync(epi).equals(readFileSync(parity)),
        "rendered entrypoint.sh must equal the contract-rendered template's bytes — the interactive slice re-renders the same template later, so the hash input must not move");
    } finally {
      rmSync(parity, { force: true });
    }
    assert.ok(statSync(epi).mode & 0o111, "the rendered entrypoint.sh must be executable (parity with the interactive slice's chmod 0755)");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("#160 instance: --skip-build + existing image + unchanged hash exits 0, not 1 (silent set-e death)", () => {
  const repo = fixtureRepo();
  try {
    const first = runPhase(repo);
    assert.equal(first.r.status, 0, `first pass must succeed: ${first.r.stderr}`);
    writeFileSync(join(repo, "stub", "docker"),
      '#!/bin/sh\nprintf \'%s\\n\' "$*" >> docker-calls.txt\n[ "$1" = image ] && [ "$2" = inspect ] && exit 0\nexit 1\n');
    chmodSync(join(repo, "stub", "docker"), 0o755);
    spawnSync("bash", ["-c",
      "cat .sandcastle/Dockerfile.afk .sandcastle/entrypoint.sh | shasum -a 256 | awk '{print $1}' > .sandcastle/.image-build-hash-afk"],
      { cwd: repo });
    const second = runPhase(repo);
    assert.equal(second.r.status, 0,
      "re-run with existing image + unchanged hash must exit 0 (pre-fix the phase returned 1 via the trailing [[ ]] && warn)");
    const calls = readFileSync(join(repo, "docker-calls.txt"), "utf8");
    assert.match(calls, /image inspect/, "the skip-build branch must be the one taken (image inspected)");
    assert.doesNotMatch(calls, /\bbuild\b/, "no build may be attempted — a build call here means the hash drifted and the test is covering the wrong branch");
    const noWarn = readBucket(readFileSync(join(repo, "buckets.txt"), "utf8"), "warn_calls");
    assert.ok(!noWarn.includes("changed but --skip-build"),
      "unchanged hash must take the false arm — no skip-build warn");
    spawnSync("bash", ["-c", "echo deadbeef > .sandcastle/.image-build-hash-afk"], { cwd: repo });
    const third = runPhase(repo);
    assert.equal(third.r.status, 0, "drifted hash under --skip-build must still exit 0 (warn arm, not a set-e death)");
    const drifted = readBucket(readFileSync(join(repo, "buckets.txt"), "utf8"), "warn_calls");
    assert.match(drifted, /changed but --skip-build/,
      "drifted hash must fire the warn arm — otherwise this test is not on the skip-build path at all");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("#198: main.mts is the deterministic stock+pass+wiring shape — the #260/#189 wiring survives regeneration", () => {
  const repo = fixtureRepo();
  try {
    const { r } = runPhase(repo);
    assert.equal(r.status, 0, `phase must succeed offline: ${r.stderr}`);
    const main = readFileSync(join(repo, ".sandcastle", "main.mts"), "utf8");
    assert.equal(main, EXPECTED_MAIN, "main.mts drifted from stock init + parameterization pass + #260/#189 wiring");
    const guardAt = main.indexOf("await startupGuard(");
    const loopAt = main.indexOf("queueResult = await runQueue({");
    const finallyAt = main.indexOf("} finally {");
    const teardownAt = main.indexOf("await PROXY.teardown();");
    const tokenAt = main.indexOf('const AFK_GH_TOKEN = process.env.GH_TOKEN ?? "";');
    const delAt = main.indexOf("delete process.env.GH_TOKEN;");
    const tsAt = main.indexOf("delete process.env.TAILSCALE_AUTHKEY;");
    const exitAt = main.indexOf("process.exit(queueResult.exitCode);");
    assert.ok(guardAt > -1 && guardAt < loopAt, "the #189 guard must be wired BEFORE the queue loop");
    assert.ok(tokenAt > -1 && delAt > tokenAt, "GH_TOKEN must be captured BEFORE the ADR-0002 delete (#260) — the host-side gh subprocess rides the captured token");
    assert.ok(delAt > -1 && delAt < loopAt, "the GH_TOKEN delete must precede the queue loop — the dist resolveEnv fallback reads the runner process env for declared-empty names; the delete is what keeps the ambient host value out of the container (#337)");
    assert.ok(tsAt > delAt && tsAt < loopAt, "the TAILSCALE_AUTHKEY delete must follow the GH_TOKEN delete and precede the queue loop — #219 keeps Tailscale TUI-only, and the loadForwards exclusion alone cannot stop the fallback re-importing the ambient value");
    assert.ok(loopAt > -1 && finallyAt > loopAt && teardownAt > finallyAt && exitAt > teardownAt, "the queue loop, its teardown-in-finally and its exit must exist in order (#328: a crashed run still tears the sidecar down)");
    assert.ok(!/runResult|erroredTurn|endOfRunSync\(/.test(main),
      "per-session boundary logic lives in afkqueue.mjs — main.mts stays a thin launcher of runQueue");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("#358: the outbox mount's owner creates the hostPath before the sandbox is constructed — fresh-tree render, order-pin, guard pins", () => {
  const repo = fixtureRepo();
  try {
    const { r } = runPhase(repo);
    assert.equal(r.status, 0, `fresh-tree phase must succeed offline: ${r.stderr}`);
    const main = readFileSync(join(repo, ".sandcastle", "main.mts"), "utf8");
    const mkdirAt = main.indexOf('mkdirSync(resolve(import.meta.dirname, "..", ".sandcastle", "outbox"), { recursive: true });');
    const dockerAt = main.indexOf("sandbox: humanOnlySandbox({ docker,");
    assert.ok(mkdirAt > -1, "the rendered runner must create .sandcastle/outbox (the path runQueue derives) — nothing else creates it before the mount");
    assert.ok(dockerAt > -1, "the rendered runner must still construct the docker sandbox carrying the outbox mount");
    assert.ok(mkdirAt < dockerAt,
      "the mkdirSync must precede the docker( mount construction — resolveUserMounts fails closed on a missing hostPath, killing the run before the queue's first iteration (the #358 defect's shape)");
    assert.ok(main.indexOf("queueResult = await runQueue({") > mkdirAt,
      "the mkdirSync must precede the runQueue call too — docker() evaluates while building runQueue's argument");
    assert.match(main, /import \{ existsSync, mkdirSync \} from "node:fs";/,
      "mkdirSync rides the existing node:fs import — no new dependency (#357: readFileSync left with the .env manifest read)");
    const slice = readFileSync(resolve(ROOT, "bin", "lib", "afkslicelib", "shipgate.sh"), "utf8");
    assert.ok(slice.includes('"mkdirSync(resolve(import.meta.dirname, \\"..\\", $AFK_OUTBOX_MKARGS), { recursive: true });"'),
      "the pass verification must pin the creation line — a provisioned runner that loses the mkdir fails provisioning loudly, same mechanism as the mount pin");
    assert.ok(slice.includes("'import { existsSync, mkdirSync } from \"node:fs\";'"),
      "the pass verification must pin the mkdirSync import — the creation line cannot survive without it");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("#127: the no-inheritance guard patterns ride the verdict bucket — PK_REQUIRED_LIST + GH_TOKEN", () => {
  const repo = fixtureRepo();
  try {
    const { r, buckets } = runPhase(repo);
    assert.equal(r.status, 0, `phase must succeed offline: ${r.stderr}`);
    const pats = readBucket(readFileSync(buckets, "utf8"), "guard_pats");
    for (const k of [...KEYS.split(" "), "GH_TOKEN", "TAILSCALE_AUTHKEY"]) {
      assert.ok(pats.includes(`delete process.env.${k}`), `AFK_GUARD_PATS must carry the ${k} delete pattern (got: ${pats})`);
    }
    const main = readFileSync(join(repo, ".sandcastle", "main.mts"), "utf8");
    assert.ok(main.includes('import { loadForwards, planEnv } from "./forwards.mjs";'), "the forwards import must be in main.mts (#337, #327)");
    assert.ok(main.includes("env: AFK_PLAN.forwarded,"), "the forwards env line must be in main.mts (#337, #327)");
    assert.ok(main.includes("ghToken: AFK_GH_TOKEN,"), "the #260 token-capture anchor must be in main.mts");
    assert.ok(main.includes(`imageName: "${IMAGE}"`), "the imageName anchor must be in main.mts");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("#127: the phase wires the secret gate and the dockerignore merge, and renders the AFK launcher", () => {
  const repo = fixtureRepo();
  try {
    const { r, buckets } = runPhase(repo);
    assert.equal(r.status, 0, `phase must succeed offline: ${r.stderr}`);
    const txt = readFileSync(buckets, "utf8");
    const gate = readBucket(txt, "secret_gate");
    assert.match(gate, /\.sandcastle\/Dockerfile\.afk/, "the secret gate must cover Dockerfile.afk");
    assert.match(gate, /\.sandcastle\/main\.mts/, "the secret gate must cover main.mts");
    assert.match(gate, /\.sandcastle\/prompt\.md/, "the secret gate must cover prompt.md");
    assert.ok(!gate.includes("bin/afk.sh"), "the AFK gate must no longer cover bin/afk.sh (launchers phase gates it)");
    assert.equal(readBucket(txt, "ensure_di"), "1", "the root .dockerignore merge must run exactly once");
    for (const mod of ["afklock.mjs", "afksync.mjs", "afkqueue.mjs", "proxylifecycle.mjs", "vmguard.mjs"]) {
      assert.ok(existsSync(join(repo, ".sandcastle", mod)), `the phase must ship .sandcastle/${mod}`);
      assert.ok(
        readFileSync(join(repo, ".sandcastle", mod)).equals(readFileSync(resolve(ROOT, ".sandcastle", mod))),
        `.sandcastle/${mod} must land as the installer clone's bytes`,
      );
    }
    assert.match(gate, /\.sandcastle\/afklock\.mjs/, "the secret gate must cover the shipped afklock.mjs");
    assert.match(gate, /\.sandcastle\/afksync\.mjs/, "the secret gate must cover the shipped afksync.mjs");
    assert.match(gate, /\.sandcastle\/afkqueue\.mjs/, "the secret gate must cover the shipped afkqueue.mjs");
    assert.match(gate, /\.sandcastle\/vmguard\.mjs/, "the secret gate must cover the shipped vmguard.mjs");
    const pkg = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));
    assert.equal(pkg.scripts.afk, "bin/afk.sh", "npm script afk must be ensured");
    assert.equal(pkg.scripts.sandcastle, "npx tsx .sandcastle/main.mts", "npm script sandcastle must be ensured");
    assert.ok(existsSync(join(repo, ".sandcastle", "prompt.md")), "prompt.md copies only-if-absent from the stock output");
    assert.ok(existsSync(join(repo, "bin", "lib", "envcheck.sh")), "the shipped lib rides with the phase");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});


function runLabelCase(dir, tracker, ghBody) {
  writeFileSync(join(dir, "gh"), `#!/bin/sh\n${ghBody}\n`);
  chmodSync(join(dir, "gh"), 0o755);
  const script = [
    "set -euo pipefail",
    'info() { printf "%s\\n" "INFO: $*"; }',
    'warn() { printf "%s\\n" "WARN: $*"; }',
    `source ${JSON.stringify(MODULE)}`,
    `afkslice_ensure_sandcastle_label ${JSON.stringify(tracker)}`,
  ].join("\n");
  return spawnSync("bash", ["-c", script], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
  });
}

test("#216: label exists (gh api 200) — info only, create never runs", () => {
  const dir = mkdtempSync(join(tmpdir(), "afk-label-"));
  try {
    const r = runLabelCase(dir, "github-issues", `
      case "$1" in
        api) exit 0 ;;
        *) echo "create must not run" >&2; exit 9 ;;
      esac`);
    assert.equal(r.status, 0, `must not die: ${r.stderr}`);
    assert.match(r.stdout, /INFO: GitHub label 'Sandcastle' already exists/);
    assert.ok(!r.stdout.includes("created GitHub label"), "create must not run when the label exists");
    assert.ok(!r.stdout.includes("WARN:"), "no warning when the label exists");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#216: label absent, create succeeds — created, no warning", () => {
  const dir = mkdtempSync(join(tmpdir(), "afk-label-"));
  try {
    const r = runLabelCase(dir, "github-issues", `
      case "$1" in
        api) exit 1 ;;
        label) exit 0 ;;
        *) exit 9 ;;
      esac`);
    assert.equal(r.status, 0, `must not die: ${r.stderr}`);
    assert.match(r.stdout, /INFO: created GitHub label 'Sandcastle'/);
    assert.ok(!r.stdout.includes("WARN:"), "no warning on a clean create");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#216: label absent, create fails — warning carries gh's real stderr AND the GH_TOKEN hint", () => {
  const dir = mkdtempSync(join(tmpdir(), "afk-label-"));
  try {
    const r = runLabelCase(dir, "github-issues", `
      case "$1" in
        api) exit 1 ;;
        label) echo "gh: Could not resolve to a Repository (out-of-scope PAT)" >&2; exit 1 ;;
        *) exit 9 ;;
      esac`);
    assert.equal(r.status, 0, `best-effort: warn, never die: ${r.stderr}`);
    assert.match(r.stdout, /WARN: could not create GitHub label 'Sandcastle': gh: Could not resolve to a Repository \(out-of-scope PAT\)/,
      "the warning must surface gh's swallowed stderr (#216's core defect)");
    assert.match(r.stdout, /overrides keyring auth — check with: env -u GH_TOKEN gh label list/,
      "the remedy must be self-contained: the check that proves/disproves the override");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#216: non-github-issues tracker — the step is a silent no-op (gh never called)", () => {
  const dir = mkdtempSync(join(tmpdir(), "afk-label-"));
  try {
    const r = runLabelCase(dir, "custom", `echo "gh must not run" >&2; exit 9`);
    assert.equal(r.status, 0, `silent no-op: ${r.stderr}`);
    assert.equal(r.stdout, "", "no info, no warning, no gh call");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});


function moduleShipHarness(repoDir, ...tail) {
  const script = [
    "set -euo pipefail",
    `cd ${JSON.stringify(repoDir)}`,
    'die() { printf "%s\\n" "ERROR: $*" >&2; exit 9; }',
    'info() { :; }',
    `SCRIPT_DIR=${JSON.stringify(resolve(ROOT, "bin"))}`,
    `source ${JSON.stringify(MODULE)}`,
    "printf '%s\\n' 'import { startupGuard } from \"./afklock.mjs\";' 'import { runQueue } from \"./afkqueue.mjs\";' > .sandcastle/main.mts",
    ...tail,
  ].join("\n");
  return spawnSync("bash", ["-c", script], { encoding: "utf8" });
}

test("#218 T1: destination closure — the ship step lands the shipped modules from their authority-named sources and the verify passes; a missing module dies naming it (T3)", () => {
  const repo = mkdtempSync(join(tmpdir(), "afkslice-ship-"));
  try {
    mkdirSync(join(repo, ".sandcastle"), { recursive: true });
    const r = moduleShipHarness(repo, "afkslice_ship_modules", "afkslice_verify_main_imports");
    assert.equal(r.status, 0, `ship + verify must pass on a fresh-provision shape: ${r.stderr}`);
    const SOURCE_ROOT = { "afklock.mjs": "afk-run/src", "afksync.mjs": "afk-run/src", "afkqueue.mjs": "afk-run/src", "humanonlymounts.mjs": "afk-run/src", "humanonlydenial.mjs": "afk-run/src", "sessionrecord.mjs": "afk-run/src", "watchdogcapture.mjs": "afk-run/src", "watchdog-sample.mjs": "afk-run/src", "watchdogproc.mjs": "afk-run/src", "watchdogtree.mjs": "afk-run/src", "watchdogevidence.mjs": "afk-run/src", "watchdogreport.mjs": "afk-run/src", "proxylifecycle.mjs": "credential-proxy/src", "forwards.mjs": "credential-proxy/src" };
    for (const mod of ["afklock.mjs", "afksync.mjs", "afkqueue.mjs", "proxylifecycle.mjs", "forwards.mjs"]) {
      assert.ok(
        readFileSync(join(repo, ".sandcastle", mod)).equals(readFileSync(resolve(ROOT, SOURCE_ROOT[mod] ?? ".sandcastle", mod))),
        `the ship step must land .sandcastle/${mod} as the installer checkout's source bytes`,
      );
    }
    rmSync(join(repo, ".sandcastle", "afkqueue.mjs"));
    const r2 = moduleShipHarness(repo, "afkslice_verify_main_imports");
    assert.equal(r2.status, 9, "the verify must die on an unresolvable import");
    assert.match(r2.stderr, /\.sandcastle\/afkqueue\.mjs is missing/, "the refusal names the missing file");
    assert.match(r2.stderr, /re-run bin\/init-repo\.sh/, "the refusal names the repair");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("#218 T2: the golden main.mts's relative-import set ⊆ the ship step's source list", () => {
  const authority = readFileSync(SHIPMANIFEST, "utf8");
  const listMatch = authority.match(/^AFK_MODULES_SHIPPED=\(([\s\S]*?)^\)/m);
  assert.ok(listMatch, "shipmanifest.sh must define AFK_MODULES_SHIPPED (the ship step's single source list, per #363)");
  const shipped = [...listMatch[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
  const importLines = EXPECTED_MAIN.split("\n").filter((l) => /^\s*(import|export)\s/.test(l) || /from\s+["']/.test(l));
  const imports = [...importLines.join("\n").matchAll(/["'](\.\.?\/[^"']+)['"]/g)].map((m) => m[1].replace(/^\.\//, ""));
  assert.ok(imports.length > 0, "the golden main.mts must carry relative imports (the wiring's) — otherwise this test is vacuous");
  for (const imp of imports) {
    assert.ok(
      shipped.includes(imp),
      `the wiring imports ./${imp} but the ship step's source list lacks it — add it to AFK_MODULES_SHIPPED (the #218 class: an import with no writer reaches a run)`,
    );
  }
});

test("#218 T5: the tracked modules export the symbols the wiring imports (wiring ↔ module lockstep)", () => {
  const slice = readFileSync(resolve(ROOT, "bin", "lib", "afkslicelib", "wiring.sh"), "utf8");
  const cases = [
    { mod: "afklock.mjs", src: readFileSync(resolve(ROOT, "afk-run", "src", "afklock.mjs"), "utf8"), symbols: ["startupGuard"] },
    { mod: "afkqueue.mjs", src: readFileSync(resolve(ROOT, "afk-run", "src", "afkqueue.mjs"), "utf8"), symbols: ["runQueue"] },
    { mod: "humanonlymounts.mjs", src: readFileSync(resolve(ROOT, "afk-run", "src", "humanonlymounts.mjs"), "utf8"), symbols: ["humanOnlySandbox"] },
    { mod: "sessionrecord.mjs", src: readFileSync(resolve(ROOT, "afk-run", "src", "sessionrecord.mjs"), "utf8"), symbols: ["humanOnlyDenialFor", "blockedLine"], wiredThrough: "afkqueue.mjs" },
    { mod: "humanonlydenial.mjs", src: readFileSync(resolve(ROOT, "afk-run", "src", "humanonlydenial.mjs"), "utf8"), symbols: ["humanOnlyDenial"], wiredThrough: "afkqueue.mjs" },
    { mod: "afksync.mjs", src: readFileSync(resolve(ROOT, "afk-run", "src", "afksync.mjs"), "utf8"), symbols: ["endOfRunSync", "STAGING_BRANCH"], wiredThrough: "afkqueue.mjs" },
    { mod: "vmguard.mjs", src: readFileSync(resolve(ROOT, "vmguard", "src", "vmguard.mjs"), "utf8"), symbols: ["startVmGuard"] },
  ];
  for (const { mod, src, symbols, wiredThrough } of cases) {
    if (!wiredThrough) {
      assert.match(
        slice,
        new RegExp(`print "import \\{ ${symbols.join(", ")} \\} from \\\\"\\.\\/${mod}\\\\";`),
        `the wiring must emit: import { ${symbols.join(", ")} } from ./${mod}`,
      );
    }
    for (const sym of symbols) {
      assert.match(src, new RegExp(`export (?:async )?(?:function|const) ${sym}\\b`), `./${mod} must export ${sym} — the wiring imports it`);
    }
  }
  const queueSrc = readFileSync(resolve(ROOT, "afk-run", "src", "afkqueue.mjs"), "utf8");
  assert.match(queueSrc, /import \{ candidateHostGatePrecheck, defaultDeepGate, defaultShapeGate, defaultSuiteGate, deepGateRequired, endOfRunSync, gateStagingFromEnv, hostToolGap, sessionBoundary, runBounded, runCandidateHostGate, STAGING_BRANCH, writeDeepRequired \} from "\.\/afksync\.mjs";/,
    'afkqueue.mjs must import { candidateHostGatePrecheck, defaultDeepGate, defaultShapeGate, defaultSuiteGate, deepGateRequired, endOfRunSync, gateStagingFromEnv, hostToolGap, sessionBoundary, runBounded, runCandidateHostGate, STAGING_BRANCH, writeDeepRequired } from ./afksync.mjs (#601: the baseline reuses runBounded; #570\'s hostToolGap routing; #604: the landing candidate\'s host run reuses the boundary\'s whole-tree executor through runCandidateHostGate/candidateHostGatePrecheck, defaultSuiteGate its fallback gate; #607: the boundary floor reads the shape gate\'s bound through defaultShapeGate and the deep threshold through deepGateRequired)');
});

test("#528 afkslice_decide_build takes the build arm when --skip-build is unset (image_ensure runs, smoke-tagged)", () => {
  const repo = mkdtempSync(join(tmpdir(), "afkslice-decide-"));
  try {
    mkdirSync(join(repo, ".sandcastle"), { recursive: true });
    const script = [
      "set -euo pipefail",
      `cd ${JSON.stringify(repo)}`,
      'die() { printf \'%s\\n\' "ERROR: $*" >&2; exit 9; }',
      'info() { :; }',
      'warn() { :; }',
      `source ${JSON.stringify(MODULE)}`,
      'ENSURE_ARGS=""',
      'ENSURE_SMOKE=""',
      'render_entrypoint() { :; }',
      'image_hash_compute() { printf "hashabc"; }',
      'image_ensure() { ENSURE_SMOKE="${IMAGE_SMOKE:-}"; ENSURE_ARGS="$*"; }',
      'AFK_DF=.sandcastle/Dockerfile.afk',
      'IMAGE_AFK=sandcastle:fixture-afk',
      'SKIP_BUILD=0',
      'afkslice_decide_build',
      '{ printf "smoke=%s\\nargs=%s\\n" "$ENSURE_SMOKE" "$ENSURE_ARGS"; } > buckets.txt',
      "",
    ].join("\n");
    const r = spawnSync("bash", ["-c", script], { encoding: "utf8", env: { ...process.env, PATH: process.env.PATH } });
    assert.equal(r.status, 0, `decide_build must pass: ${r.stderr}`);
    const out = readFileSync(join(repo, "buckets.txt"), "utf8");
    assert.match(out, /^smoke=image_smoke_afk$/m, "the AFK smoke battery env rides the ensure call");
    assert.match(out, /^args=sandcastle:fixture-afk \.sandcastle\/Dockerfile\.afk \.sandcastle\/entrypoint\.sh \.sandcastle\/\.image-build-hash-afk \.sandcastle\/\.pi-state-afk 0$/m,
      "the non-skip arm hands image_ensure exactly the AFK freshness set");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("#528 afkslice_stage_extras copies SETUP_ISSUE_TRACKER.md from the stock slice when the repo lacks it", () => {
  const repo = mkdtempSync(join(tmpdir(), "afkslice-extras-"));
  try {
    mkdirSync(join(repo, "stock"), { recursive: true });
    mkdirSync(join(repo, ".sandcastle"), { recursive: true });
    writeFileSync(join(repo, "stock", "prompt.md"), "stock prompt\n");
    writeFileSync(join(repo, "stock", "SETUP_ISSUE_TRACKER.md"), "# set up the tracker\n");
    writeFileSync(join(repo, ".sandcastle", "prompt.md"), "repo prompt\n");
    const script = [
      "set -euo pipefail",
      `cd ${JSON.stringify(repo)}`,
      'die() { printf \'%s\\n\' "ERROR: $*" >&2; exit 9; }',
      'info() { :; }',
      'warn() { :; }',
      `source ${JSON.stringify(MODULE)}`,
      'afkslice_ensure_sandcastle_label() { :; }',
      'TRACKER=github-issues',
      'afkslice_stage_extras stock scratch',
      "",
    ].join("\n");
    const r = spawnSync("bash", ["-c", script], { encoding: "utf8", env: process.env });
    assert.equal(r.status, 0, `stage_extras must pass: ${r.stderr}`);
    assert.equal(readFileSync(join(repo, ".sandcastle", "SETUP_ISSUE_TRACKER.md"), "utf8"), "# set up the tracker\n",
      "the stock tracker setup sheet lands in the slice when the repo has none");
    assert.equal(readFileSync(join(repo, ".sandcastle", "prompt.md"), "utf8"), "repo prompt\n",
      "an existing repo prompt.md is never clobbered");
    assert.ok(!existsSync(join(repo, "scratch")), "the scratch arg is removed");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
