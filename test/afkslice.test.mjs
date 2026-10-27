// Seam: the installer's AFK-slice phase (slice ① of the installer split,
// #127 — the map's phase-module shape proof). Everything from the
// Dockerfile.afk generation through the image build/smoke battery moves from
// bin/init-repo.sh into bin/lib/afkslice.sh (installer-private: never
// shipped, never in the manifest), behind ONE entry function:
//
//   phase_afk_slice STOCK_SC AFK_TMP
//
//   STOCK_SC — the stock `sandcastle init` output dir the caller produced
//              (the phase never runs init itself; the §6-gate-coupled stock
//              run stays installer-side);
//   AFK_TMP  — the caller's scratch dir, removed by the phase on the way out.
//
// Config globals in (pk_parse style, documented in the module header):
// SCRIPT_DIR, IMAGE_AFK, MODEL, MODEL_REF, THINKING, PK_REQUIRED_LIST,
// TRACKER, SKIP_BUILD. Artifacts written:
// .sandcastle/Dockerfile.afk, .sandcastle/main.mts, bin/afk.sh, bin/lib/*,
// prompt.md/SETUP copies, .gitignore merge, npm scripts, root .dockerignore.
// Verdict buckets set: AFK_GUARD_PATS (one delete line per copied provider's
// key + GH_TOKEN — the lockstep guard patterns, derived from the same parse
// the pass consumes). Dies on refusal (host die()).
//
// Dockerfile.afk unification (#127): its source of truth becomes
// bin/lib/tpl/Dockerfile.afk.tpl, rendered by render_template — the same
// single rendering path as the interactive Dockerfile. The rendered bytes
// MUST equal what the old inline sed+heredoc+awk assembly produced — the
// golden below is that output, frozen; the image-input hashes must not move.
//
// Offline proof: the build/smoke legs are glue onto imagebuild.sh's already-
// interface-tested functions; with SKIP_BUILD=1 and a docker stub the phase
// exercises pure string/stat work — no daemon, no stock init (the fixture
// stock dir supplies main.mts/prompt.md; Dockerfile.afk comes from the tpl).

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

// Provisioning-time values, frozen to match test/parameterize.test.mjs's
// fixtures (the phase feeds the same pass the same way).
const MODEL = "glm-5.3-flash";
const MODEL_REF = "greenpt/glm-5.3-flash";
const THINKING = "medium";
const IMAGE = "sandcastle:fixture-afk";
const KEYS = "GREENPT_API_KEY TENSORX_API_KEY";

// Minimal stock-shaped main.mts — the anchors the pass keys on, plus the
// stock template's own comment block and promptFile line: the comment block
// is the #198 wiring pass's guard-insertion anchor (present in the real
// stock init output; parameterize.awk ignores it, so it is absent from that
// suite's fixture) and promptFile is a pass-through line inside run() that
// the wiring's re-indent must preserve.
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

// The sync tail the phase appends after the wiring pass: the #18 errored-turn
// guard, DEFERRED (the flag is set in the detection loop, the EXIT waits for
// the sync), plus the end-of-run sync itself. Byte pin keeps the tail from
// drifting out of the phase (#198: the wiring must survive regeneration —
// the pre-#198 shape lived only in git and 6d55f9e's re-render stripped it).
const WIRING_TAIL = `
// Errored-turn guard (#18, local mitigation for upstream #17): pi exits 0
// even when the final model turn errored (e.g. 401 from a present-but-invalid
// key), so run() would report success for a run that did nothing. Inspect the
// LAST assistant message of the captured session; an errored turn sets the
// flag — the EXIT is deferred until after the end-of-run sync (#188: pre-#188
// the merge happened inside run(), so an errored-turn exit still had its
// commits on main; now the sync is ours and must run in every resolve path).
// Removable once pi fixes print-mode exit semantics.
let erroredTurn = false;
try {
  const lastIteration = runResult.iterations[runResult.iterations.length - 1];
  const rawSession = lastIteration?.sessionId
    ? await AFK_AGENT.sessionStorage?.readHostSession?.(process.cwd(), lastIteration.sessionId)
    : undefined;
  if (rawSession) {
    const sessionLines = rawSession.trimEnd().split("\\n");
    for (let i = sessionLines.length - 1; i >= 0; i--) {
      let entry;
      try { entry = JSON.parse(sessionLines[i]); } catch { continue; }
      if (entry?.type === "message" && entry.message?.role === "assistant") {
        if (entry.message.stopReason === "error") {
          console.error(\`AFK guard: final model turn errored (\${entry.message.errorMessage ?? "unknown"}) — exiting 1 after the sync (see #17/#18).\`);
          erroredTurn = true;
        }
        break;
      }
    }
  }
} catch {
  // The guard must never break a healthy run; diagnostics live in the session log.
}

// End-of-run sync (#188): the shared preflight AGAIN (a tree dirtied during
// the run is the incident's exact shape), then \`git merge --ff-only
// afk/staging\` with stderr captured — never upstream's swallowed SyncError.
// On success the staging branch is deleted, only after the merge landed
// (the #162 ordering); on refusal the failure is classified (dirty /
// mid-merge / locked / detached via the module's own named repair, non-ff
// from the merge's captured stderr) and printed as a compact guide — the
// runner never stashes, resets, or aborts on its own. The run-end report
// itself stays launcher-side (#181: it appends after both tee chains drain,
// which only the launcher can order), reading base..HEAD — it never reads
// the staging branch, so the branch delete here cannot starve it. Evidence
// keys on the REAL ref (afk/staging via rev-parse), never run()'s header
// string (the incident's two-temp-names mismatch).
const syncResult = endOfRunSync({ repoRoot: resolve(import.meta.dirname, ".."), deleteOnSuccess: true });
if (syncResult.outcome === "refused") process.exit(1);
if (erroredTurn) process.exit(1);
`;

// The expected main.mts: the pass's items 1–6 output (hand-derived in
// parameterize.test.mjs, same fixture values) + the #198 post-render wiring
// (imports, the #189 startupGuard before run(), the #188 staging-branch
// try/catch) + the appended sync tail (deferred #18 exit + endOfRunSync).
// Hand-derived by applying the documented passes to STOCK_MAIN and
// cross-checked against the pre-strip reference bytes
// (`git show 6d55f9e^:.sandcastle/main.mts`) — the wiring blocks below are
// byte-faithful to that reference; only the parameterized values differ.
const EXPECTED_MAIN = `import { run, pi } from "@earendil-works/pi-coding-agent";
import { z } from "zod";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { startupGuard } from "./afklock.mjs";
import { endOfRunSync, STAGING_BRANCH } from "./afksync.mjs";

// Security guard (docs/specs/install-refactor.md §6, ADR-0002): host env
// values must NEVER reach the container — keys come only from
// .sandcastle/.env (resolveEnv reads the file first). Deleting these
// kills the only leak path: an empty .env value falling through to an
// inherited host variable. One delete per copied provider's key (#91),
// derived from the same parse the installer gates with — plus GH_TOKEN.
delete process.env.GREENPT_API_KEY;
delete process.env.TENSORX_API_KEY;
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

const AFK_AGENT = pi("${MODEL_REF}:${THINKING}");

// #188 branch strategy: sandcastle commits onto afk/staging INSIDE its
// worktree and never touches the host tree — the host-side merge is ours
// (endOfRunSync below), so upstream's bare-catch SyncError (stderr
// swallowed, mattpocock/sandcastle#1053) is never reached.
let runResult;
try {
  runResult = await run({
    agent: AFK_AGENT,
    maxIterations: 20,
    branchStrategy: { type: "branch", branch: STAGING_BRANCH },
    sandbox: docker({ imageName: "${IMAGE}", mounts: configMounts }),
    promptFile: "./.sandcastle/prompt.md",
  });
} catch (err) {
  // Catch path (#188): run() wraps Effect.runPromise and rethrows, so a
  // release failure AFTER a successful run rejects and discards the result
  // (upstream mattpocock/sandcastle#1048). Reconcile from the staging
  // branch instead: commits ahead of the launcher's pinned base
  // (AFKREPORT_BASE, exported by the launcher since #188) sync by the same
  // path — and this path NEVER deletes the branch, success or not: the run
  // still failed, and the human inspects what survived.
  console.error(\`AFK run rejected: \${err?.message ?? err}\`);
  endOfRunSync({ repoRoot: resolve(import.meta.dirname, ".."), deleteOnSuccess: false });
  process.exit(1);
}
` + WIRING_TAIL;

// The phase is driven in a fixture repo dir: package.json (npm-scripts
// target), a stock dir (init output stand-in), models.json, and a PATH stub
// so docker/gh cannot escape offline. Deliberately NO .sandcastle/entrypoint.sh:
// a fresh repo has none when this phase runs (the interactive slice renders
// it later), and the phase must render its own copy before hashing/building
// with it (#159). The fixture used to pre-create it — which is exactly why
// the fresh-repo ordering bug survived the suite.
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
  // ADR-0010: the phase pins the pi CLI version via `pi --version` — stub it
  // so the rendered Dockerfile (and the frozen golden) is host-independent.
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
    // Host helpers the phase consumes (installer-defined; stubbed here — the
    // gate/dockignore pins live in their own suites, the wiring is asserted
    // via the recorders). The gate itself is NOT stubbed: since #142 the
    // module sources secretgate.sh and carries it, so the recorder shadows the
    // per-file MATCHER the gate calls — the real gate runs end to end and the
    // files it classifies are the files it gates.
    'die() { printf \'%s\\n\' "ERROR: $*" >&2; exit 9; }',
    'info() { :; }',
    'warn() { WARN_CALLS="$WARN_CALLS|$1"; }',
    'WARN_CALLS=""',
    'ENSURE_DI_CALLS=0',
    'ensure_dockerignore() { ENSURE_DI_CALLS=$((ENSURE_DI_CALLS+1)); }',
    'SECRET_GATE_CALLS=""',
    // The config globals (pk_parse style), exactly as the installer sets them.
    // SCRIPT_DIR is the INSTALLER's dir (<repo>/bin) — the phase resolves
    // parameterize.awk and the tpls from $SCRIPT_DIR/lib/.
    `SCRIPT_DIR=${JSON.stringify(resolve(ROOT, "bin"))}`,
    `MODEL=${JSON.stringify(MODEL)}`,
    `MODEL_REF=${JSON.stringify(MODEL_REF)}`,
    `THINKING=${JSON.stringify(THINKING)}`,
    `IMAGE_AFK=${JSON.stringify(IMAGE)}`,
    `PK_REQUIRED_LIST=${JSON.stringify(KEYS)}`,
    'TRACKER=github-issues',
    'SKIP_BUILD=1',
    // #141: the phase no longer reads a caller-set DOCKERIGNORE_ROOT array —
    // dockerignore_entries (dockerignore.sh) is the single source of truth and
    // the caller provides it by dynamic scope, like ensure_dockerignore. The
    // harness stubs both.
    'dockerignore_entries() { printf "%s\\n" "node_modules" ".git" ".sandcastle/.env"; }',
    `source ${JSON.stringify(MODULE)}`,
    // After the source, so it survives: the module's own gate resolves its
    // matcher at call time (dynamic scope, like die).
    'secret_literal_in() { SECRET_GATE_CALLS="$SECRET_GATE_CALLS|$1"; return 1; }',
    'phase_afk_slice stock afktmp',
    // Buckets out (files, not stdout parsing — the patterns are multi-line-safe).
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
  // ADR-0010: Dockerfile.afk.tpl now carries __PI_CLI_PKG__ — the golden is
  // the render of the tpl through the fixture's frozen stub pin (9.9.9)
  // plus the render stamp, not a byte-copy of the tpl.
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
  // Regression: ADR-0007 made .sandcastle/entrypoint.sh a build input of BOTH
  // images (the AFK hash AND Dockerfile.afk's COPY from the repo-root context)
  // but left its render in the interactive slice, which runs AFTER this phase.
  // On a fresh repo (no prior successful install) the hash's `cat` failed —
  // "cat: .sandcastle/entrypoint.sh: No such file or directory" — and set -e
  // killed the installer with no ERROR banner. The fixture no longer pre-
  // creates the file, so every test in this suite now walks the fresh-repo
  // path; this test pins the contract explicitly.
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
  // The #161 e2e could not reach this branch: a fresh repo has no image (its
  // stub fails inspect), and --skip-build never writes the hash file, so
  // AFK_INPUTS_CHANGED stays 1 and the warn arm runs. This test builds the
  // exact lethal state — image "exists" (inspect stub → 0) and a hash file
  // matching the inputs the phase computes. Pre-fix, `[[ cond ]] && warn`
  // was the phase's last statement: a false condition returned 1 and the
  // installer's bare call site died silently under set -e.
  const repo = fixtureRepo();
  try {
    // First pass renders Dockerfile.afk + entrypoint.sh via the normal
    // image-missing path (the fixture's inspect stub fails).
    const first = runPhase(repo);
    assert.equal(first.r.status, 0, `first pass must succeed: ${first.r.stderr}`);
    // Upgrade the stub: the image now "exists". Every docker call is
    // recorded so the test proves the skip-branch was TAKEN (inspect called,
    // build never attempted) — otherwise a future hash-formula change would
    // push the phase down a different path and the test would pass vacuously
    // (advisor review on the #159 fix). The hash file uses imagebuild.sh's
    // exact formula so AFK_INPUTS_CHANGED computes 0.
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
    // Vacuousness guard (advisor review): under SKIP_BUILD the phase never
    // builds, so exit-0 alone proves nothing about WHICH arm ran. The warn
    // recorder in runPhase makes the arms observable: unchanged hash → the
    // fixed line's FALSE path (no warn — pre-fix this was the return-1
    // killer); drifted hash → the warn arm fires, still exit 0.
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

test("#198: main.mts is the deterministic stock+pass+wiring shape — the #188/#189 wiring survives regeneration", () => {
  const repo = fixtureRepo();
  try {
    const { r } = runPhase(repo);
    assert.equal(r.status, 0, `phase must succeed offline: ${r.stderr}`);
    const main = readFileSync(join(repo, ".sandcastle", "main.mts"), "utf8");
    assert.equal(main, EXPECTED_MAIN, "main.mts drifted from stock init + parameterization pass + #188/#189 wiring");
    // The deferred-exit shape, asserted explicitly (byte equality alone would
    // not say WHY the shape is load-bearing): try/catch around run(), the
    // erroredTurn flag, the final deleteOnSuccess:true sync and the deferred
    // exit AFTER it — an errored turn must not skip the sync.
    const guardAt = main.indexOf("await startupGuard(");
    const runAt = main.indexOf("runResult = await run({");
    const flagAt = main.indexOf("let erroredTurn = false;");
    const syncAt = main.indexOf("const syncResult = endOfRunSync(");
    const exitAt = main.indexOf("if (erroredTurn) process.exit(1);");
    assert.ok(guardAt > -1 && guardAt < runAt, "the #189 guard must be wired BEFORE run()");
    assert.ok(flagAt > -1 && syncAt > -1 && exitAt > -1, "the #18 flag, the sync and the deferred exit must all exist");
    assert.ok(flagAt < syncAt && syncAt < exitAt, "the sync must run in every resolve path — the errored-turn exit is deferred until after it");
    assert.match(main, /endOfRunSync\(\{ repoRoot: resolve\(import\.meta\.dirname, "\.\."\), deleteOnSuccess: true \}\)/,
      "the resolve-path sync deletes the branch after the merge");
    assert.match(main, /endOfRunSync\(\{ repoRoot: resolve\(import\.meta\.dirname, "\.\."\), deleteOnSuccess: false \}\)/,
      "the catch path reconciles and never deletes");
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
    // The pass-verification anchors stay in the phase's verify loop; the
    // executed proof that they hold is the byte-exact main.mts above — spot-
    // check two of them on the artifact.
    const main = readFileSync(join(repo, ".sandcastle", "main.mts"), "utf8");
    assert.ok(main.includes('entry.message.stopReason === "error"'), "the #18 guard anchor must be in main.mts");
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
    // #129: the launcher renders (and their gate coverage) moved to the
    // launchers phase — the AFK gate covers exactly the AFK-generated files.
    assert.ok(!gate.includes("bin/afk.sh"), "the AFK gate must no longer cover bin/afk.sh (launchers phase gates it)");
    assert.equal(readBucket(txt, "ensure_di"), "1", "the root .dockerignore merge must run exactly once");
    // #218: the runtime modules the wiring imports ship with the phase (raw
    // cp from the installer clone — the destination closure), and the secret
    // gate covers them (cheap defense-in-depth over the shipped bytes).
    for (const mod of ["afklock.mjs", "afksync.mjs"]) {
      assert.ok(existsSync(join(repo, ".sandcastle", mod)), `the phase must ship .sandcastle/${mod}`);
      assert.ok(
        readFileSync(join(repo, ".sandcastle", mod)).equals(readFileSync(resolve(ROOT, ".sandcastle", mod))),
        `.sandcastle/${mod} must land as the installer clone's bytes`,
      );
    }
    assert.match(gate, /\.sandcastle\/afklock\.mjs/, "the secret gate must cover the shipped afklock.mjs");
    assert.match(gate, /\.sandcastle\/afksync\.mjs/, "the secret gate must cover the shipped afksync.mjs");
    // #129: the launcher render check moved to test/launchersphase.test.mjs.
    const pkg = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));
    assert.equal(pkg.scripts.afk, "bin/afk.sh", "npm script afk must be ensured");
    assert.equal(pkg.scripts.sandcastle, "npx tsx .sandcastle/main.mts", "npm script sandcastle must be ensured");
    assert.ok(existsSync(join(repo, ".sandcastle", "prompt.md")), "prompt.md copies only-if-absent from the stock output");
    assert.ok(existsSync(join(repo, "bin", "lib", "envcheck.sh")), "the shipped lib rides with the phase");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

// --- #216: the Sandcastle-label step (afkslice_ensure_sandcastle_label) —
// diagnose, don't guess. A behavior-scripted gh stub exercises the three
// outcomes; info/warn ride dynamic scope exactly as runPhase's preamble
// records them (installer-defined helpers the module never defines).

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

// --- #218: the AFK runtime modules ship to the provisioned repo --------------
// The #198 wiring emits two relative imports into every generated main.mts
// (./afklock.mjs, ./afksync.mjs); pre-#218 nothing wrote those files, so the
// first AFK run died ERR_MODULE_NOT_FOUND after the image build and smoke
// test had both passed. Three pins here:
//   T1 — the destination closure: the ship step + afkslice_verify_main_
//        imports prove the INSTALLED main.mts's imports resolve in the
//        provisioned repo. Resolution against the installer clone proves
//        nothing (the modules exist there regardless) — the destination is
//        the only faithful form. The verify's die names the missing file and
//        the repair (T3's refusal shape, same test).
//   T2 — set equality: the golden main.mts's relative-import set ⊆ the ship
//        step's source list — a future wiring import without a ship-list
//        update reds here, not in the field.
//   T5 — export lockstep: the tracked modules export the symbols the wiring
//        imports — wiring ↔ module drift dies in the suite.

// Harness: a scratch repo with a synthetic main.mts carrying exactly the
// wiring's two relative imports; the real installer clone's bin/ feeds
// SCRIPT_DIR so the ship step copies the REAL tracked modules — and every
// resolution runs against THIS cwd's .sandcastle/, the destination.
function moduleShipHarness(repoDir, ...tail) {
  const script = [
    "set -euo pipefail",
    `cd ${JSON.stringify(repoDir)}`,
    'die() { printf "%s\\n" "ERROR: $*" >&2; exit 9; }',
    'info() { :; }',
    `SCRIPT_DIR=${JSON.stringify(resolve(ROOT, "bin"))}`,
    `source ${JSON.stringify(MODULE)}`,
    "printf '%s\\n' 'import { startupGuard } from \"./afklock.mjs\";' 'import { endOfRunSync, STAGING_BRANCH } from \"./afksync.mjs\";' > .sandcastle/main.mts",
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
    for (const mod of ["afklock.mjs", "afksync.mjs"]) {
      assert.ok(
        readFileSync(join(repo, ".sandcastle", mod)).equals(readFileSync(resolve(ROOT, ".sandcastle", mod))),
        `the ship step must land .sandcastle/${mod} as the installer clone's bytes`,
      );
    }
    // The net (T3): with one module gone from the DESTINATION, the verify
    // alone must die naming the file and the repair — ship is deliberately
    // not re-run (the gate runs after it, never instead of it).
    rmSync(join(repo, ".sandcastle", "afksync.mjs"));
    const r2 = moduleShipHarness(repo, "afkslice_verify_main_imports");
    assert.equal(r2.status, 9, "the verify must die on an unresolvable import");
    assert.match(r2.stderr, /\.sandcastle\/afksync\.mjs is missing/, "the refusal names the missing file");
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
  // The same import-surface shapes the install-time gate extracts (import/
  // export statements + from-clauses) — path arguments (promptFile:
  // "./.sandcastle/prompt.md") are not specifiers and must not count.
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
    { mod: "afksync.mjs", src: readFileSync(resolve(ROOT, ".sandcastle", "afksync.mjs"), "utf8"), symbols: ["endOfRunSync", "STAGING_BRANCH"] },
  ];
  for (const { mod, src, symbols } of cases) {
    // The wiring's emitted import (afkslice_write_wiring_awk's print line —
    // the quotes are awk-escaped in the heredoc).
    assert.match(
      slice,
      new RegExp(`print "import \\{ ${symbols.join(", ")} \\} from \\\\"\\.\\/${mod}\\\\";"`),
      `the wiring must emit: import { ${symbols.join(", ")} } from ./${mod}`,
    );
    for (const sym of symbols) {
      assert.match(src, new RegExp(`export (?:async )?(?:function|const) ${sym}\\b`), `./${mod} must export ${sym} — the wiring imports it`);
    }
  }
});
