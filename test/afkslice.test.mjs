
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const MODULE = resolve(ROOT, "bin", "lib", "afkslice.sh");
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
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { startupGuard } from "./afklock.mjs";
import { runQueue } from "./afkqueue.mjs";

// Security guard (docs/specs/install-refactor.md §6, ADR-0002): host env
// values must NEVER reach the container — keys come only from
// .sandcastle/.env (resolveEnv reads the file first). Deleting these
// kills the only leak path: an empty .env value falling through to an
// inherited host variable. One delete per copied provider's key (#91),
// derived from the same parse the installer gates with — plus GH_TOKEN.
delete process.env.GREENPT_API_KEY;
delete process.env.TENSORX_API_KEY;
// #260: capture the tracker token BEFORE the ADR-0002 delete — the queue
// loop's own gh calls (the pick and the boundary closures) re-inject it
// per invocation, on the spawned process's env object only. process.env
// stays token-free (the container leak path above stays dead), the token
// never enters a prompt or the sandbox, and a missing host token still
// authenticates via the keyring.
const AFK_GH_TOKEN = process.env.GH_TOKEN ?? "";
delete process.env.GH_TOKEN;

// Config staging (ADR-0007): the provisioned config is mounted read-only
// at /home/agent/.sandcastle-config/ and the image's ENTRYPOINT wrapper
// copies it into /home/agent/.pi/agent/ at container start — nothing
// config-ish is baked, so provider/advisor edits take effect on the next
// launch without a rebuild. models.json is required (fail fast with the
// remedy); advisor.json is optional (pi-advisor-flow defaults without it).
if (!existsSync(".sandcastle/models.json")) {
  console.error("ERROR: .sandcastle/models.json missing — run bin/init-repo.sh to provision (it copies your host provider config into the repo).");
  process.exit(1);
}
const configMounts = [
  { hostPath: ".sandcastle/models.json", sandboxPath: "/home/agent/.sandcastle-config/models.json", readonly: true },
  ...(existsSync(".sandcastle/advisor.json")
    ? [{ hostPath: ".sandcastle/advisor.json", sandboxPath: "/home/agent/.sandcastle-config/advisor.json", readonly: true }]
    : []),
  // Git credential (ADR-0012): none — the fine-grained PAT (GH_TOKEN, via the
  // runner env) rides the helper baked into the image at build time.
];

// #189 launch-time guard: the shared sync preflight (bin/lib/afksync.sh
// --preflight — the launcher's checks exec'd, ONE definition of dirty/
// mid-merge/detached/locked, never a TypeScript reimplementation) plus the
// single-flight lock (.sandcastle/afk.lock — mkdir-atomic, mtime heartbeat,
// stale takeover) so no second AFK run can sync concurrently — closing the
// direct-main.mts hole from the 2026-10-22 21:20 incident, where the
// launcher's preflight was simply skipped. A refusal prints the named repair
// and exits non-zero; the lock is released on every exit path (exit / SIGINT
// / SIGTERM traps inside the module) or goes stale and is taken over. The
// lock blocks only a second AFK run; interactive sessions are policy
// (AGENTS.md), not something a lock can or should police. Note: afkslice.sh
// regenerates main.mts on installer re-runs, so this wiring lives in git
// (pinned by test/afklock.test.mjs) and must be re-applied after a re-render
// — the same rule the #18 guard already lives under.
await startupGuard({ repoRoot: resolve(import.meta.dirname, "..") });

// Blank template: customize this to build your own orchestration.
// Run this with: npx tsx .sandcastle/main.mts
// Or add to package.json scripts: "sandcastle": "npx tsx .sandcastle/main.mts"

export const template = true;

const AFK_AGENT = pi("greenpt/glm-5.3-flash:medium");

// #260 queue loop: one invocation = a sequence of one-ticket sessions, each
// followed by its boundary sync (afkqueue.mjs). The loop picks the lowest
// open ready-for-agent ticket host-side (gh), generates the per-session
// prompt, runs the agent on afk/staging in the sandbox, then boundary-syncs:
// a landed boundary derives closure from the \`#N:\` commit subjects that
// reached main and closes those issues with the merge sha (the agent never
// closes anything — a close must imply merged). A non-ff refusal schedules
// an absorb session (main merged INTO afk/staging) instead of stranding the
// run; every exit path prints the landed/skipped/absorbed/failed summary.
// Boundary + closure details live in afkqueue.mjs/afksync.mjs; the run-end
// report stays launcher-side (#181).
const queueResult = await runQueue({
  repoRoot: resolve(import.meta.dirname, ".."),
  run,
  agent: AFK_AGENT,
  sandbox: docker({ imageName: "sandcastle:fixture-afk", mounts: configMounts }),
  maxIterations: 20,
  ghToken: AFK_GH_TOKEN,
});
process.exit(queueResult.exitCode);
`;

function fixtureRepo() {
  const dir = mkdtempSync(join(tmpdir(), "afkslice-"));
  mkdirSync(join(dir, ".sandcastle"), { recursive: true });
  mkdirSync(join(dir, "stock"), { recursive: true });
  mkdirSync(join(dir, "stub"), { recursive: true });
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

test("#127: the tpl renders to the golden through the frozen pin value (render path parity)", () => {
  const out = join(tmpdir(), "afkslice-parity-" + process.pid + ".rendered");
  const r = spawnSync(
    "bash",
    ["-c", `source ${JSON.stringify(resolve(ROOT, "bin", "lib", "render.sh"))} && source ${JSON.stringify(resolve(ROOT, "bin", "lib", "pimirror.sh"))} && render_template "${out.replace(/"/g, '\\\"')}" "${TPL.replace(/"/g, '\\\"')}" "PI_CLI_PKG=@earendil-works/pi-coding-agent@9.9.9" && pimirror_stamp_append "${out.replace(/"/g, '\\\"')}" Dockerfile.afk.tpl "$PIMIRROR_TPL_SHA_DOCKERFILE_AFK"`],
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
    assert.ok(readFileSync(epi).equals(readFileSync(resolve(ROOT, "bin", "lib", "tpl", "entrypoint.sh.tpl"))),
      "rendered entrypoint.sh must equal the placeholder-free template's bytes — the interactive slice re-renders the same template later, so the hash input must not move");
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
    const loopAt = main.indexOf("const queueResult = await runQueue({");
    const tokenAt = main.indexOf('const AFK_GH_TOKEN = process.env.GH_TOKEN ?? "";');
    const delAt = main.indexOf("delete process.env.GH_TOKEN;");
    const exitAt = main.indexOf("process.exit(queueResult.exitCode);");
    assert.ok(guardAt > -1 && guardAt < loopAt, "the #189 guard must be wired BEFORE the queue loop");
    assert.ok(tokenAt > -1 && delAt > -1 && tokenAt < delAt, "GH_TOKEN must be captured BEFORE the ADR-0002 delete (#260)");
    assert.ok(loopAt > -1 && exitAt > -1, "the queue loop and its exit must exist");
    assert.ok(!/runResult|erroredTurn|endOfRunSync\(/.test(main),
      "per-session boundary logic lives in afkqueue.mjs — main.mts stays a thin launcher of runQueue");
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
    for (const k of [...KEYS.split(" "), "GH_TOKEN"]) {
      assert.ok(pats.includes(`delete process.env.${k}`), `AFK_GUARD_PATS must carry the ${k} delete pattern (got: ${pats})`);
    }
    const main = readFileSync(join(repo, ".sandcastle", "main.mts"), "utf8");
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
    for (const mod of ["afklock.mjs", "afksync.mjs", "afkqueue.mjs"]) {
      assert.ok(existsSync(join(repo, ".sandcastle", mod)), `the phase must ship .sandcastle/${mod}`);
      assert.ok(
        readFileSync(join(repo, ".sandcastle", mod)).equals(readFileSync(resolve(ROOT, ".sandcastle", mod))),
        `.sandcastle/${mod} must land as the installer clone's bytes`,
      );
    }
    assert.match(gate, /\.sandcastle\/afklock\.mjs/, "the secret gate must cover the shipped afklock.mjs");
    assert.match(gate, /\.sandcastle\/afksync\.mjs/, "the secret gate must cover the shipped afksync.mjs");
    assert.match(gate, /\.sandcastle\/afkqueue\.mjs/, "the secret gate must cover the shipped afkqueue.mjs");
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

test("#218 T1: destination closure — the ship step lands both modules and the verify passes; a missing module dies naming it (T3)", () => {
  const repo = mkdtempSync(join(tmpdir(), "afkslice-ship-"));
  try {
    mkdirSync(join(repo, ".sandcastle"), { recursive: true });
    const r = moduleShipHarness(repo, "afkslice_ship_modules", "afkslice_verify_main_imports");
    assert.equal(r.status, 0, `ship + verify must pass on a fresh-provision shape: ${r.stderr}`);
    for (const mod of ["afklock.mjs", "afksync.mjs", "afkqueue.mjs"]) {
      assert.ok(
        readFileSync(join(repo, ".sandcastle", mod)).equals(readFileSync(resolve(ROOT, ".sandcastle", mod))),
        `the ship step must land .sandcastle/${mod} as the installer clone's bytes`,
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
  const slice = readFileSync(MODULE, "utf8");
  const listMatch = slice.match(/^AFK_MODULES_SHIPPED=\(([\s\S]*?)^\)/m);
  assert.ok(listMatch, "afkslice.sh must define AFK_MODULES_SHIPPED (the ship step's single source list)");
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
  const slice = readFileSync(MODULE, "utf8");
  const cases = [
    { mod: "afklock.mjs", src: readFileSync(resolve(ROOT, ".sandcastle", "afklock.mjs"), "utf8"), symbols: ["startupGuard"] },
    { mod: "afkqueue.mjs", src: readFileSync(resolve(ROOT, ".sandcastle", "afkqueue.mjs"), "utf8"), symbols: ["runQueue"] },
    { mod: "afksync.mjs", src: readFileSync(resolve(ROOT, ".sandcastle", "afksync.mjs"), "utf8"), symbols: ["endOfRunSync", "STAGING_BRANCH"], wiredThrough: "afkqueue.mjs" },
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
  const queueSrc = readFileSync(resolve(ROOT, ".sandcastle", "afkqueue.mjs"), "utf8");
  assert.match(queueSrc, /import \{ endOfRunSync, mergeBlockedLabel, STAGING_BRANCH \} from "\.\/afksync\.mjs";/,
    'afkqueue.mjs must import { endOfRunSync, mergeBlockedLabel, STAGING_BRANCH } from ./afksync.mjs');
});
