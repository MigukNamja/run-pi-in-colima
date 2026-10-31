// #167 — the launcher exit-code map, pinned exactly as the tails say it
// (ratified work order: no new codes, no taxonomy — pin what exists).
//
// The ratified map (the #156 record's contract-2 row, corrected on #167):
//
//   1        any launcher-owned refusal (die / ERROR+exit), both launchers —
//            the module-owned keygate matrix is already behavioral-pinned in
//            keygate.test.mjs; the LAUNCHER-owned dies are pinned here
//   run RC   preserved by the afk run path (`exit "$RC"`) — owned by
//            afksync.test.mjs e2e (rc 0/1/130); referenced, not duplicated
//   130/143  quiet passthrough before the capture scan — owned by afksync
//   TUI      status passthrough via `exec npx` — the PLAIN-exec path is
//            pinned here (the herdr-pane path's passthrough is already
//            herdrrelease.test.mjs's)
//
// The gh/perms/entrypoint/git-credential matrix (2/3/4/5) is container-
// internal — the afk smoke probe's own exit codes, user-visible only through
// the launcher's die legend. Pinned here twice: behaviorally (a failed smoke
// probe exits 1 and the legend names the whole matrix) and structurally (the
// probe→code mapping in the launcher bytes, order-free — the bytes run
// entrypoint(4) before perms(3) while the legend lists perms first, so order
// is not contract).
//
// Harness: the keygate pattern — real launcher bytes in a fixture repo,
// stubbed docker/npx/pi on PATH, fixture Dockerfiles carrying the CURRENT
// render stamps (the stamp guard refuses older renders), seeded pi-state
// manifests (the #153 gate), a clean git repo (#158's launch-time sync
// preflight). No docker daemon, no network.
//
// Not pinned here, by the work order's boundaries: run-path RC preservation
// + the 130/143 quiet path (afksync's suite), the herdr-pane passthrough
// (herdrrelease's suite), the keygate refusal matrix (keygate.test.mjs), the
// legend's SENTENCE wording (sentence text is #170's seam — only the probe
// codes are pinned), no -h/usage pin (tui.sh has no -h handler at all).
import { test } from "node:test";
import assert from "node:assert/strict";
import { execSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const TUI_SH = resolve(ROOT, "bin", "tui.sh");
const AFK_SH = resolve(ROOT, "bin", "afk.sh");

const sha256 = (s) => createHash("sha256").update(s).digest("hex");
const TUI_MTS = 'import { interactive } from "@ai-hero/sandcastle";\ninteractive({ docker: { imageName: "sandcastle:launcherexit" } });\n';
const MAIN_MTS = 'const AFK_AGENT = pi("greenpt/glm-5.3-flash:medium");\nrun({ docker: { imageName: "sandcastle:launcherexit-afk" } });\n';
// ADR-0010: both launchers re-pin the pi CLI versions from the host at launch
// and refuse a stale render stamp, so the fixture Dockerfiles carry the real
// pinned shape with the CURRENT template hashes (computed live) — with the
// stub `pi` (9.9.9) the re-pin is an idempotent no-op and the seeded hashes
// stay valid. Same fixtures as keygate's harness (the launchers cannot tell
// the difference, which is the point).
const tplSha = (tpl) => sha256(readFileSync(resolve(ROOT, "bin", "lib", "tpl", tpl)));
const stamp = (tpl) => `# ADR-0010 render stamp: tpl ${tpl} sha256:${tplSha(tpl)} — template changed? run bin/init-repo.sh\n`;
const DF =
  "FROM scratch\n" +
  "RUN npm install -g @earendil-works/pi-coding-agent@9.9.9\n" +
  "RUN cd /home/agent && for p in \"pi-web-access@9.9.9\"  ; do pi install \"npm:$p\" --no-approve || exit 1; done\n" +
  "COPY entrypoint.sh /usr/local/bin/sandcastle-entrypoint.sh\n" +
  stamp("Dockerfile.tpl");
const DF_AFK =
  "FROM scratch\n" +
  "RUN npm install -g @earendil-works/pi-coding-agent@9.9.9\n" +
  "COPY entrypoint.sh /usr/local/bin/sandcastle-entrypoint.sh\n" +
  stamp("Dockerfile.afk.tpl");
// ADR-0007: the entrypoint script is an image input and is pre-checked by
// both launchers.
const EPI = "#!/bin/sh\nexec \"$@\"\n";
const MODELS = JSON.stringify({
  providers: {
    greenpt: { baseUrl: "https://example.invalid", apiKey: "${GREENPT_API_KEY}", models: [] },
    kapitsa: { baseUrl: "https://example.invalid", apiKey: "${KAPITSA_API_KEY}", models: [] },
    tensorx: { baseUrl: "https://example.invalid", apiKey: "${TENSORX_API_KEY}", models: [] },
  },
});
// #219: TAILSCALE_AUTHKEY rides along — bin/tui.sh's launcher-scoped gate
// requires it, so the tui fixtures must satisfy it (the afk fixtures must
// NOT: required-by-tui alone is the contract under test).
const VALID_ENV = "GREENPT_API_KEY=sk_valid_key\nKAPITSA_API_KEY=sk_valid_kapitsa_key\nTENSORX_API_KEY=sk_valid_tensorx_key\nGH_TOKEN=ghp_valid_token\nTAILSCALE_AUTHKEY=tskey-auth-sandbox-fixture-value\n";

// The fixture repo, provisioned the way the installer leaves it: launchers +
// shipped modules, runner inputs, hash- and pi-state-seeded build inputs so
// the up-to-date path skips the build, a clean git clone (#158's sync
// preflight), and stubs on PATH. The npx stub records every invocation and
// exits NPX_EXIT when set (case 1's passthrough payload); the docker stub
// records every invocation, succeeds preflight/inspect/build-verify, and
// fails `run` — the afk smoke battery is the only docker `run` in the paths
// under test, so that is the suite's injected smoke-failure point (case 4).
function sandbox(envContent) {
  const dir = mkdtempSync(join(tmpdir(), "launcherexit-"));
  execSync("git init -q -b main && git -c user.email=t@t -c user.name=t commit --allow-empty -q -m init", { cwd: dir, stdio: "ignore" });
  mkdirSync(join(dir, "bin", "lib"), { recursive: true });
  mkdirSync(join(dir, ".sandcastle"), { recursive: true });
  mkdirSync(join(dir, "stub"));
  for (const m of ["envcheck", "herdrrelease", "imagebuild", "pimirror", "nodedeps", "tsname", "afksync"]) {
    copyFileSync(resolve(ROOT, "bin", "lib", `${m}.sh`), join(dir, "bin", "lib", `${m}.sh`));
  }
  copyFileSync(TUI_SH, join(dir, "bin", "tui.sh"));
  copyFileSync(AFK_SH, join(dir, "bin", "afk.sh"));
  chmodSync(join(dir, "bin", "tui.sh"), 0o755);
  chmodSync(join(dir, "bin", "afk.sh"), 0o755);
  // The stubs' dir is PATH-first. `pi` reports the version the fixture
  // Dockerfiles pin (9.9.9) so the launch-time re-pin never rewrites bytes.
  const piStub = join(dir, "stub", "pi");
  writeFileSync(piStub, '#!/usr/bin/env bash\nprintf "%s\\n" "9.9.9"\n');
  chmodSync(piStub, 0o755);
  const dockerStub = join(dir, "stub", "docker");
  writeFileSync(
    dockerStub,
    '#!/usr/bin/env bash\nprintf "%s\\n" "$*" >> "$DOCKER_LOG"\n[[ "$1" == "run" ]] && exit 1\nexit 0\n',
  );
  chmodSync(dockerStub, 0o755);
  const npxStub = join(dir, "stub", "npx");
  writeFileSync(
    npxStub,
    '#!/usr/bin/env bash\nprintf "%s\\n" "$*" >> "$NPX_LOG"\n[[ -n "${NPX_ENV_DUMP:-}" ]] && env > "$NPX_ENV_DUMP"\n[[ -n "${NPX_EXIT:-}" ]] && exit "$NPX_EXIT"\nexit 0\n',
  );
  chmodSync(npxStub, 0o755);
  writeFileSync(join(dir, ".sandcastle", "tui.mts"), TUI_MTS);
  writeFileSync(join(dir, ".sandcastle", "main.mts"), MAIN_MTS);
  writeFileSync(join(dir, ".sandcastle", "Dockerfile"), DF);
  writeFileSync(join(dir, ".sandcastle", "Dockerfile.afk"), DF_AFK);
  writeFileSync(join(dir, ".sandcastle", "entrypoint.sh"), EPI);
  chmodSync(join(dir, ".sandcastle", "entrypoint.sh"), 0o755);
  // #218: the fixture repo is "provisioned the way the installer leaves it",
  // which now includes the AFK runtime modules (real tracked bytes) — the
  // launcher's runtime-module die reads this fixture as pre-fix otherwise.
  for (const mod of ["afklock.mjs", "afksync.mjs"]) {
    copyFileSync(resolve(ROOT, ".sandcastle", mod), join(dir, ".sandcastle", mod));
  }
  writeFileSync(join(dir, ".sandcastle", "models.json"), MODELS);
  writeFileSync(join(dir, ".sandcastle", "prompt.md"), "gh issue list\n");
  // Hash inputs are Dockerfile + entrypoint.sh (ADR-0007); the pi-state
  // manifests are recorded via the module itself (deterministic pi stub) so
  // build-if-needed + the pi-state gate both skip.
  writeFileSync(join(dir, ".sandcastle", ".image-build-hash"), sha256(DF + EPI) + "\n");
  writeFileSync(join(dir, ".sandcastle", ".image-build-hash-afk"), sha256(DF_AFK + EPI) + "\n");
  const home = join(dir, "home");
  mkdirSync(join(home, ".pi", "agent", "npm", "node_modules", "pi-web-access"), { recursive: true });
  writeFileSync(join(home, ".pi", "agent", "npm", "node_modules", "pi-web-access", "package.json"), JSON.stringify({ name: "pi-web-access", version: "9.9.9" }) + "\n");
  const seed = spawnSync(
    "bash",
    [
      "-c",
      'source "$LIB" && ' +
        'pi_state_write .sandcastle/.pi-state "$(pi_state_manifest .sandcastle/Dockerfile)" && ' +
        'pi_state_write .sandcastle/.pi-state-afk "$(pi_state_manifest .sandcastle/Dockerfile.afk)"',
      "fixture-pi-state",
    ],
    { cwd: dir, env: { ...process.env, LIB: resolve(ROOT, "bin", "lib", "imagebuild.sh"), PATH: `${join(dir, "stub")}:${process.env.PATH}`, HOME: home } },
  );
  assert.equal(seed.status, 0, `pi-state seeding failed: ${seed.stderr}`);
  setEnv(dir, envContent);
  return dir;
}

function setEnv(dir, envContent) {
  const f = join(dir, ".sandcastle", ".env");
  if (envContent === null) rmSync(f, { force: true });
  else if (envContent !== undefined) writeFileSync(f, envContent);
  if (existsSync(f)) chmodSync(f, 0o600);
}

function launch(dir, script, extraEnv = {}, extraArgs = []) {
  // HOME is isolated into the fixture (matching npm tree) so the ADR-0010
  // re-pin is deterministic. HERDR_* are blanked so the plain-exec path is
  // deterministic even under a herdr-driven parent (the pane path belongs to
  // herdrrelease.test.mjs).
  return spawnSync("bash", [join(dir, "bin", script), ...extraArgs], {
    encoding: "utf8",
    cwd: dir,
    env: {
      ...process.env,
      HOME: join(dir, "home"),
      PATH: `${join(dir, "stub")}:${process.env.PATH}`,
      DOCKER_LOG: join(dir, "docker.log"),
      NPX_LOG: join(dir, "npx.log"),
      HERDR_PANE_ID: "",
      HERDR_ENV: "",
      ...extraEnv,
    },
  });
}

// ANSI-stripped first ERROR line + continuations up to a blank line (afk's
// dies render red; the TEXT is what must match) — keygate's refusalLine.
const refusalLine = (r) => {
  const lines = (r.stderr || "")
    .split("\n")
    .map((l) => l.replace(/\x1b\[[0-9;]*m/g, ""));
  const i = lines.findIndex((l) => l.startsWith("ERROR: "));
  if (i === -1) return undefined;
  let j = i + 1;
  while (j < lines.length && lines[j] !== "") j++;
  return lines.slice(i, j).join("\n");
};
const npxLog = (dir) => (existsSync(join(dir, "npx.log")) ? readFileSync(join(dir, "npx.log"), "utf8").trim().split("\n").filter(Boolean) : []);

// --- case 1: TUI status passthrough (the tripwire) ---------------------------
// `exec npx …` makes the runner's status the launcher's status. This is the
// case a subshell swap (`npx … || exit 1`) silently breaks — the reason the
// work order lands this map before any launcher refactor. Keygate's stubs all
// exit 0, so no existing suite can see this collapse.

test("#167 tui passthrough: the runner's status IS the launcher's (exec is load-bearing)", () => {
  const dir = sandbox(VALID_ENV);
  try {
    const r = launch(dir, "tui.sh", { NPX_EXIT: "7" });
    assert.equal(r.status, 7, `expected the runner's status through exec, got rc=${r.status}; stderr: ${r.stderr}`);
    assert.deepEqual(npxLog(dir), ["--yes tsx .sandcastle/tui.mts"], "build skipped (seeded hash + pi-state); the runner was exec'd");
    assert.ok(!refusalLine(r), "no refusal on the happy path");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- cases 2 + 3: launcher-owned refusals exit 1 ------------------------------
// The launcher-owned dies (not the module-owned keygate matrix, which
// keygate.test.mjs already pins behaviorally): the runner-inputs checks.

test("#167 afk launcher-owned refusal exits 1 (main.mts missing — bin/afk.sh's die)", () => {
  const dir = sandbox(VALID_ENV);
  try {
    rmSync(join(dir, ".sandcastle", "main.mts"));
    const r = launch(dir, "afk.sh");
    assert.equal(r.status, 1, `expected refusal rc=1, got rc=${r.status}; stderr: ${r.stderr}`);
    const line = refusalLine(r);
    assert.ok(line, "refusal must go to stderr as an ERROR line");
    assert.ok(line.includes(".sandcastle/main.mts"), `refusal must name the missing file: ${line}`);
    assert.ok(line.includes("run bin/init-repo.sh"), `refusal must state the fix: ${line}`);
    assert.deepEqual(npxLog(dir), [], "no build, no run — the refusal is pre-flight");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#167 tui launcher-owned refusal exits 1 (tui.mts missing — bin/tui.sh's ERROR+exit)", () => {
  const dir = sandbox(VALID_ENV);
  try {
    rmSync(join(dir, ".sandcastle", "tui.mts"));
    const r = launch(dir, "tui.sh");
    assert.equal(r.status, 1, `expected refusal rc=1, got rc=${r.status}; stderr: ${r.stderr}`);
    const line = refusalLine(r);
    assert.ok(line, "refusal must go to stderr as an ERROR line");
    assert.ok(line.includes(".sandcastle/tui.mts"), `refusal must name the missing file: ${line}`);
    assert.ok(line.includes("run bin/init-repo.sh"), `refusal must state the fix: ${line}`);
    assert.deepEqual(npxLog(dir), [], "no build, no run — the refusal is pre-flight");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- case 4: afk smoke failure → rc 1 + the die legend ------------------------
// A stale hash forces the build branch (keygate's #113 fixture trick); the
// build "succeeds" via the stubs, then the smoke probe's docker run fails →
// the launcher dies rc 1 with the legend naming the whole container-internal
// matrix. The legend's wording is #170's seam; only the probe codes pin here.

test("#167 afk smoke failure exits 1 and the die legend names the whole matrix (gh=2 perms=3 entrypoint=4 git credential=5)", () => {
  const dir = sandbox(VALID_ENV);
  try {
    writeFileSync(join(dir, ".sandcastle", ".image-build-hash-afk"), "stale\n");
    const r = launch(dir, "afk.sh");
    assert.equal(r.status, 1, `expected smoke-failure rc=1, got rc=${r.status}; stderr: ${r.stderr}`);
    const line = refusalLine(r);
    assert.ok(line, "the smoke die must go to stderr as an ERROR line");
    assert.ok(line.includes("smoke test failed"), `the refusal must be the smoke die: ${line}`);
    for (const code of ["gh=2", "perms=3", "entrypoint=4", "git credential=5"]) {
      assert.ok(line.includes(code), `the legend must name ${code}: ${line}`);
    }
    assert.deepEqual(
      npxLog(dir).filter((l) => l.includes("tsx")),
      [],
      "the runner never execs — the smoke gate stops the launch after the build",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- case 5: structural probe→code pin (mapping only, order-free) -------------
// Comment-stripped scan (the #154 whole-line pattern) of the committed
// launcher — the rendered twin of afk.sh.tpl whose byte-equality with the
// render is the goldens' contract, and the same bytes the sandbox copies and
// executes (so the work order's teeth demo — mutate the launcher copy, watch
// the pin redden — exercises exactly this scan). The MAPPING is the pin:
// gh→2, perms→3, entrypoint→4, git credential→5. Order is deliberately not
// asserted (the bytes run entrypoint before perms; the legend lists perms
// first); the legend's wording stays unpinned (#170's seam).

const stripComments = (src) => src.replace(/^[ \t]*#.*$/gm, "");

test("#167 structural probe→code pin: gh→2, perms→3, entrypoint→4, git credential→5 (mapping only, order-free)", () => {
  const src = stripComments(readFileSync(AFK_SH, "utf8"));
  assert.match(src, /gh --version[^\n]*\|\| exit 2\b/, "the gh probe must refuse with 2");
  assert.match(src, /test -x \/usr\/local\/bin\/sandcastle-entrypoint\.sh[^\n]*\|\| exit 4\b/, "the entrypoint probe must refuse with 4");
  assert.match(src, /test -w \/home\/agent\/\.pi\/agent[^\n]*\|\| exit 3\b/, "the perms probe must refuse with 3");
  const credProbes = src.split("\n").filter((l) => /git-credential-sandcastle|credential\.helper|insteadof/.test(l));
  assert.ok(credProbes.length >= 4, `the git-credential probe matrix must be present (${credProbes.length} lines)`);
  for (const l of credProbes) {
    assert.match(l, /exit 5\b/, `every git-credential probe must refuse with 5: ${l.trim()}`);
  }
});

// --- #236: the live-pane attach is OPT-IN (launcher half) --------------------
// The probe bytes (test/attachgate.test.mjs) read exactly TUI_ATTACH=1 — the
// launcher must export it iff --attach, and never on a plain run. The dump
// comes from INSIDE the npx stub, so this asserts what the runner actually
// receives, not what the launcher meant to do. The `--` form proves the
// interception is word-boundary exact: `-- --attach` must reach tui.mts as
// prompt TEXT (the advisor's escape hatch for a prompt literally saying
// "--attach"), not be eaten as a flag.
test("#236 tui: --attach exports TUI_ATTACH=1 to the runner; a plain run never does (even with a stale ambient export)", () => {
  const dir = sandbox(VALID_ENV);
  const dump = join(dir, "env-dump.txt");
  // TUI_ATTACH=1 AMBIENT — the launcher must unset it: the CLI flag is the
  // sole determinant of the opt-in, not the invoking environment.
  const plain = launch(dir, "tui.sh", { NPX_ENV_DUMP: dump, TUI_ATTACH: "1" });
  assert.equal(plain.status, 0, plain.stderr);
  assert.doesNotMatch(readFileSync(dump, "utf8"), /^TUI_ATTACH=1$/m, "a plain run must not opt into the attach — not even via a stale ambient export");
  const attach = launch(dir, "tui.sh", { NPX_ENV_DUMP: dump }, ["--attach"]);
  assert.equal(attach.status, 0, attach.stderr);
  assert.match(readFileSync(dump, "utf8"), /^TUI_ATTACH=1$/m);
});

test("#236 tui: --attach composes with resume flags — both ride along (flags apply on fallthrough)", () => {
  const dir = sandbox(VALID_ENV);
  const dump = join(dir, "env-dump.txt");
  const r = launch(dir, "tui.sh", { NPX_ENV_DUMP: dump }, ["--attach", "-c"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(readFileSync(dump, "utf8"), /^TUI_ATTACH=1$/m, "--attach must still opt in");
  assert.match(npxLog(dir).at(-1), /-c$/, "-c must be forwarded so it applies if the fallthrough boot happens");
});

test("#236 tui: -- is verbatim — `-- --attach -c` reaches tui.mts as prompt text, not flags", () => {
  const dir = sandbox(VALID_ENV);
  const dump = join(dir, "env-dump.txt");
  const r = launch(dir, "tui.sh", { NPX_ENV_DUMP: dump }, ["--", "--attach", "-c"]);
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(readFileSync(dump, "utf8"), /^TUI_ATTACH=1$/m, "nothing before -- may be intercepted");
  const last = npxLog(dir).at(-1);
  assert.match(last, /--attach -c$/, "everything after -- must be forwarded verbatim (prompt text, not flags)");
});
