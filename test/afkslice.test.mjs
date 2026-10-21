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
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

// Minimal stock-shaped main.mts — the anchors the pass keys on (identical to
// parameterize.test.mjs's STOCK fixture; one source of truth for the shape).
const STOCK_MAIN = `import { run, pi } from "@earendil-works/pi-coding-agent";
import { z } from "zod";

export const template = true;

await run({
  agent: pi("${MODEL}"),
  sandbox: docker(),
});
`;

// The #18 errored-turn exit guard, appended verbatim after run() (the moved
// heredoc; the byte pin keeps the guard from drifting out of the phase).
const GUARD = `
// Errored-turn guard (#18, local mitigation for upstream #17): pi exits 0
// even when the final model turn errored (e.g. 401 from a present-but-invalid
// key), so run() would report success for a run that did nothing. Inspect the
// LAST assistant message of the captured session and exit non-zero when its
// stopReason is "error". Removable once pi fixes print-mode exit semantics.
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
          console.error(\`AFK guard: final model turn errored (\${entry.message.errorMessage ?? "unknown"}) — exiting 1 (see #17/#18).\`);
          process.exit(1);
        }
        break;
      }
    }
  }
} catch {
  // The guard must never break a healthy run; diagnostics live in the session log.
}
`;

// The expected main.mts: the pass's items 1–6 output (hand-derived in
// parameterize.test.mjs, same fixture values) + the appended guard.
const EXPECTED_MAIN = `import { run, pi } from "@earendil-works/pi-coding-agent";
import { z } from "zod";
import { existsSync } from "node:fs";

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
  // Git credential (ADR-0008): this repo's read-write deploy key + the
  // generated ssh_config/known_hosts, mounted read-only at /home/agent/.ssh.
  { hostPath: ".sandcastle/ssh", sandboxPath: "/home/agent/.ssh", readonly: true },
];

export const template = true;

const AFK_AGENT = pi("${MODEL_REF}:${THINKING}");

const runResult = await run({
  agent: AFK_AGENT,
  maxIterations: 20,
  branchStrategy: { type: "merge-to-head" },
  sandbox: docker({ imageName: "${IMAGE}", mounts: configMounts }),
});
` + GUARD;

// The phase is driven in a fixture repo dir: package.json (npm-scripts
// target), a stock dir (init output stand-in), the models.json + entrypoint.sh
// the build hashes cover (ADR-0007: hash inputs are Dockerfile + entrypoint,
// the config itself is mounted), and a PATH stub so docker/gh cannot escape
// offline.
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
  writeFileSync(join(dir, ".sandcastle", "entrypoint.sh"), "#!/bin/sh\nexit 0\n");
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
    'warn() { :; }',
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
    '{ printf "secret_gate=%s\\n" "$SECRET_GATE_CALLS"; printf "ensure_di=%s\\n" "$ENSURE_DI_CALLS"; } >> ' + JSON.stringify(buckets),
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

test("#127: main.mts is the deterministic stock+pass shape — items 1–6 plus the #18 guard", () => {
  const repo = fixtureRepo();
  try {
    const { r } = runPhase(repo);
    assert.equal(r.status, 0, `phase must succeed offline: ${r.stderr}`);
    assert.equal(readFileSync(join(repo, ".sandcastle", "main.mts"), "utf8"), EXPECTED_MAIN, "main.mts drifted from stock init + parameterization pass + #18 guard");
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
