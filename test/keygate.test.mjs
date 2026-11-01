// Seam: the key gate at the two launcher entry points (issue #57, M16).
// bin/tui.sh used to preflight .env with a naive grep — a quoted placeholder
// (`KEY="PASTE_…"`) sailed past it and surfaced later as a 401 (or a silent
// in-container gh auth miss), while bin/afk.sh applied the gate module's
// fail-closed classification. Both launchers now source bin/lib/envcheck.sh
// and require both keys via env_require_key — one rule, three thin adapters
// (installer gate, AFK launcher, interactive launcher).
//
// Spec, independent of the implementation:
//   - refusal matrix (BOTH launchers): missing GREENPT_API_KEY, quoted/padded
//     placeholder GREENPT_API_KEY, missing GH_TOKEN, placeholder GH_TOKEN —
//     each refusal names the key, states the reason and the fix, and never
//     echoes the value;
//   - the refusal happens BEFORE any image build (the npx stub never logs a
//     build on a bad .env);
//   - with a valid .env the preflight passes and launch proceeds (the runner
//     is exec'd, no build);
//   - the refusal text is identical between the AFK and interactive launchers
//     (single-sourced in the module);
//   - structural: the installer's launcher template sources the module and
//     requires both keys; the naive grep is gone from template and committed
//     launcher; committed launcher copies match the RENDERED template bytes
//     (the required-key names are baked at render time from the parse owner,
//     #90).
//
// Tests spawn the real launcher bytes offline: stubbed docker/npx on PATH,
// the shipped module copied into a sandbox repo, hash-matched build inputs so
// the valid case skips the build. No docker, no live provisioning.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const TUI_SH = resolve(import.meta.dirname, "..", "bin", "tui.sh");
const ROOT = resolve(import.meta.dirname, "..");
const AFK_SH = resolve(import.meta.dirname, "..", "bin", "afk.sh");
const TPL_TUI_SH = resolve(import.meta.dirname, "..", "bin", "lib", "tpl", "tui.sh.tpl");
const ENVCHECK = resolve(import.meta.dirname, "..", "bin", "lib", "envcheck.sh");
const HERDRRELEASE = resolve(import.meta.dirname, "..", "bin", "lib", "herdrrelease.sh");
const IMAGEBUILD = resolve(import.meta.dirname, "..", "bin", "lib", "imagebuild.sh");
const PIMIRROR = resolve(import.meta.dirname, "..", "bin", "lib", "pimirror.sh");
const NODEDEPS = resolve(import.meta.dirname, "..", "bin", "lib", "nodedeps.sh");
const TSNAME = resolve(import.meta.dirname, "..", "bin", "lib", "tsname.sh");
const AFKSYNC = resolve(import.meta.dirname, "..", "bin", "lib", "afksync.sh");
const AFKLOG = resolve(import.meta.dirname, "..", "bin", "lib", "afklog.awk");   // #179: the launcher tail pipes through it
const AFKREPORT = resolve(import.meta.dirname, "..", "bin", "lib", "afkreport.sh"); // #181: the launcher sources the run-end report
const AFKLOGROTATE = resolve(import.meta.dirname, "..", "bin", "lib", "afklogrotate.sh"); // #233: the launcher sources the success-path rotation

const sha256 = (s) => createHash("sha256").update(s).digest("hex");
const TUI_MTS = 'import { interactive } from "@ai-hero/sandcastle";\ninteractive({ docker: { imageName: "sandcastle:keygate" } });\n';
// #92 shape: the agent line carries the QUALIFIED reference (resolved at
// install time); the launchers never parse it, but the fixture stays honest.
const MAIN_MTS = 'const AFK_AGENT = pi("greenpt/glm-5.3-flash:medium");\nrun({ docker: { imageName: "sandcastle:keygate-afk" } });\n';
// ADR-0010: both launchers re-pin the pi CLI + package versions from the
// host at launch (host = source of truth), so the fixture Dockerfiles carry
// the real pinned shape — with the stub `pi` below (9.9.9) the re-pin is an
// idempotent no-op and the seeded hashes stay valid. The launchers also
// refuse a stale render stamp, so the fixture carries the CURRENT template
// hashes (computed live — the stamp-freshness test in pimirror.test.mjs
// enforces that the shipped constants match these same templates).
const tplSha = (tpl) => createHash("sha256").update(readFileSync(resolve(import.meta.dirname, "..", "bin", "lib", "tpl", tpl))).digest("hex");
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
// ADR-0007: the entrypoint script is an image input (hashed with the
// Dockerfile) and its existence is pre-checked by both launchers.
const EPI = "#!/bin/sh\nexec \"$@\"\n";
const MODELS = JSON.stringify({
  providers: {
    greenpt: { baseUrl: "https://example.invalid", apiKey: "${GREENPT_API_KEY}", models: [] },
    kapitsa: { baseUrl: "https://example.invalid", apiKey: "${KAPITSA_API_KEY}", models: [] },
    tensorx: { baseUrl: "https://example.invalid", apiKey: "${TENSORX_API_KEY}", models: [] },
  },
});

// The valid-launch arrangement: image inspect (stub) says the image exists and
// the hash files match the inputs, so build-if-needed skips the build and the
// launcher execs the runner (stubbed npx).
function sandbox(envContent) {
  const dir = mkdtempSync(join(tmpdir(), "keygate-"));
  // #158: the launcher now carries a launch-time sync preflight — the fixture
  // must be a launch-safe clone (clean git repo). Untracked fixture files are
  // deliberately left untracked: --untracked-files=no must not refuse them.
  execSync("git init -q -b main && git -c user.email=t@t -c user.name=t commit --allow-empty -q -m init", { cwd: dir, stdio: "ignore" });
  mkdirSync(join(dir, "bin", "lib"), { recursive: true });
  mkdirSync(join(dir, ".sandcastle"), { recursive: true });
  mkdirSync(join(dir, "stub"));
  // ADR-0010: the launchers probe `pi --version` for the host pin — stub it
  // (the docker/gh stubs' dir is PATH-first) so the re-pin is deterministic.
  writeFileSync(join(dir, "stub", "pi"), "#!/bin/sh\necho 9.9.9\n");
  chmodSync(join(dir, "stub", "pi"), 0o755);
  copyFileSync(TUI_SH, join(dir, "bin", "tui.sh"));
  copyFileSync(AFK_SH, join(dir, "bin", "afk.sh"));
  chmodSync(join(dir, "bin", "tui.sh"), 0o755);
  chmodSync(join(dir, "bin", "afk.sh"), 0o755);
  // The shipped module + seam the way the installer provisions them.
  copyFileSync(ENVCHECK, join(dir, "bin", "lib", "envcheck.sh"));
  copyFileSync(HERDRRELEASE, join(dir, "bin", "lib", "herdrrelease.sh"));
  copyFileSync(IMAGEBUILD, join(dir, "bin", "lib", "imagebuild.sh"));
  copyFileSync(PIMIRROR, join(dir, "bin", "lib", "pimirror.sh"));
  copyFileSync(NODEDEPS, join(dir, "bin", "lib", "nodedeps.sh"));
  copyFileSync(TSNAME, join(dir, "bin", "lib", "tsname.sh"));   // #242: the launcher sources it before the name block
  copyFileSync(AFKSYNC, join(dir, "bin", "lib", "afksync.sh"));   // #162: the launcher sources it before the run
  copyFileSync(AFKLOG, join(dir, "bin", "lib", "afklog.awk"));     // #179: the launcher tail pipes through it
  copyFileSync(AFKREPORT, join(dir, "bin", "lib", "afkreport.sh")); // #181: the launcher sources the run-end report
  copyFileSync(AFKLOGROTATE, join(dir, "bin", "lib", "afklogrotate.sh")); // #233: the launcher sources the success-path rotation
  // Stubs: docker (preflight + image inspect always succeed) and npx (records
  // every invocation — build or runner — and succeeds).
  const dockerStub = join(dir, "stub", "docker");
  const npxStub = join(dir, "stub", "npx");
  writeFileSync(dockerStub, '#!/usr/bin/env bash\nprintf "%s\\n" "$*" >> "$DOCKER_LOG"\nexit 0\n');
  writeFileSync(npxStub, '#!/usr/bin/env bash\nprintf "%s\\n" "$*" >> "$NPX_LOG"\nexit 0\n');
  chmodSync(dockerStub, 0o755);
  chmodSync(npxStub, 0o755);
  // Provisioned runner inputs (parsed for the image tag; hashed for the build
  // skip — same formula the launchers use).
  writeFileSync(join(dir, ".sandcastle", "tui.mts"), TUI_MTS);
  writeFileSync(join(dir, ".sandcastle", "main.mts"), MAIN_MTS);
  writeFileSync(join(dir, ".sandcastle", "Dockerfile"), DF);
  writeFileSync(join(dir, ".sandcastle", "Dockerfile.afk"), DF_AFK);
  writeFileSync(join(dir, ".sandcastle", "entrypoint.sh"), EPI);
  chmodSync(join(dir, ".sandcastle", "entrypoint.sh"), 0o755);
  // #218: a provisioned repo's .sandcastle/ carries the AFK runtime modules
  // (the launchers' runtime-module die reads the fixture as pre-fix otherwise).
  // Real tracked bytes — the same shape the ship step lands.
  for (const mod of ["afklock.mjs", "afksync.mjs"]) {
    copyFileSync(resolve(import.meta.dirname, "..", ".sandcastle", mod), join(dir, ".sandcastle", mod));
  }
  // ADR-0010: the launchers probe $HOME/.pi/agent/npm for the host's package
  // versions — the fake HOME carries the same versions the fixture Dockerfiles
  // pin (9.9.9), so the launch-time re-pin is an idempotent byte no-op.
  const home = join(dir, "home");
  mkdirSync(join(home, ".pi", "agent", "npm", "node_modules", "pi-web-access"), { recursive: true });
  writeFileSync(join(home, ".pi", "agent", "npm", "node_modules", "pi-web-access", "package.json"), JSON.stringify({ name: "pi-web-access", version: "9.9.9" }) + "\n");
  writeFileSync(join(dir, ".sandcastle", "models.json"), MODELS);
  writeFileSync(join(dir, ".sandcastle", "prompt.md"), "gh issue list\n");
  // Hash inputs are Dockerfile + entrypoint.sh (ADR-0007 — config is not an
  // image input). The pi-state manifests (#153) are recorded the same way the
  // launcher records them after a verified build — via the module itself (a
  // deterministic pi stub supplies the version), so build-if-needed + the
  // pi-state gate both skip and the runner is exec'd.
  writeFileSync(join(dir, ".sandcastle", ".image-build-hash"), sha256(DF + EPI) + "\n");
  writeFileSync(join(dir, ".sandcastle", ".image-build-hash-afk"), sha256(DF_AFK + EPI) + "\n");
  const piStub = join(dir, "stub", "pi");
  // The stub must report the SAME version the fixture Dockerfiles pin (9.9.9):
  // the launcher re-pins before hashing, and a differing version would rewrite
  // the pinned bytes → hash mismatch → a build instead of the exec assertion.
  writeFileSync(piStub, '#!/usr/bin/env bash\nprintf "%s\\n" "9.9.9"\n');
  chmodSync(piStub, 0o755);
  spawnSync(
    "bash",
    [
      "-c",
      'source "$LIB" && ' +
        'pi_state_write .sandcastle/.pi-state "$(pi_state_manifest .sandcastle/Dockerfile)" && ' +
        'pi_state_write .sandcastle/.pi-state-afk "$(pi_state_manifest .sandcastle/Dockerfile.afk)"',
      "fixture-pi-state",
    ],
    { cwd: dir, env: { ...process.env, LIB: IMAGEBUILD, PATH: `${join(dir, "stub")}:${process.env.PATH}`, HOME: home } },
  );
  // #219: every fixture .env carries a real-shaped TAILSCALE_AUTHKEY by
  // default — bin/tui.sh requires it (the launcher-scoped gate), so the
  // pre-existing refusal-matrix tests must not trip over the NEW gate. A
  // test that exercises the TAILSCALE_AUTHKEY gate itself passes its own
  // content (or strips the line) explicitly.
  if (typeof envContent === "string" && !/^TAILSCALE_AUTHKEY=/m.test(envContent)) {
    envContent += "TAILSCALE_AUTHKEY=tskey-auth-sandbox-fixture-value\n";
  }
  setEnv(dir, envContent);
  return dir;
}

function setEnv(dir, envContent) {
  const f = join(dir, ".sandcastle", ".env");
  if (envContent === null) rmSync(f, { force: true });
  else if (envContent !== undefined) writeFileSync(f, envContent);
  if (existsSync(f)) chmodSync(f, 0o600);
}

function launch(dir, script) {
  // ADR-0010: the launchers probe $HOME/.pi/agent/npm for the host's package
  // versions — isolate HOME into the fixture (with a matching npm tree) so
  // the re-pin is deterministic and the seeded hashes stay valid.
  const home = join(dir, "home");
  return spawnSync("bash", [join(dir, "bin", script)], {
    encoding: "utf8",
    cwd: dir,
    env: {
      ...process.env,
      HOME: home,
      PATH: `${join(dir, "stub")}:${process.env.PATH}`,
      DOCKER_LOG: join(dir, "docker.log"),
      NPX_LOG: join(dir, "npx.log"),
    },
  });
}

// The refusal BLOCK, with ANSI coloring stripped (afk.sh's own dies render
// red; the module's env_die is plain — the TEXT is what must match). Since
// #126 the module's refusals can span lines (collect-all provider-key lists,
// the agreement buckets), so the helper returns the ERROR: line plus its
// continuation lines up to the next blank line.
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

// --- the refusal matrix, driven on the real launcher bytes ------------------

const CASES = [
  {
    name: "missing GREENPT_API_KEY",
    env: "GH_TOKEN=ghp_valid_token\n",
    key: "GREENPT_API_KEY", reason: "missing",
  },
  {
    name: "quoted placeholder GREENPT_API_KEY (the bug the naive grep let through)",
    env: 'GREENPT_API_KEY="PASTE_DEDICATED_GREENPT_KEY_HERE"\nGH_TOKEN=ghp_valid_token\n',
    key: "GREENPT_API_KEY", reason: "placeholder",
  },
  {
    name: "missing GH_TOKEN",
    env: "GREENPT_API_KEY=sk_valid_key\nKAPITSA_API_KEY=sk_valid_kapitsa_key\nTENSORX_API_KEY=sk_valid_tensorx_key\n",
    key: "GH_TOKEN", reason: "missing",
  },
  {
    name: "padded+quoted placeholder GH_TOKEN",
    env: 'GREENPT_API_KEY=sk_valid_key\nKAPITSA_API_KEY=sk_valid_kapitsa_key\nTENSORX_API_KEY=sk_valid_tensorx_key\nGH_TOKEN=  "PASTE_DEDICATED_GREENPT_KEY_HERE"  \n',
    key: "GH_TOKEN", reason: "placeholder",
  },
];

for (const c of CASES) {
  for (const script of ["afk.sh", "tui.sh"]) {
    test(`refusal matrix / ${c.name} → ${script} refuses, build never invoked`, () => {
      const dir = sandbox(c.env);
      try {
        const r = launch(dir, script);
        assert.equal(r.status, 1, `expected refusal, got rc=${r.status}; stderr: ${r.stderr}`);
        const line = refusalLine(r);
        assert.ok(line, "refusal must go to stderr as an ERROR line");
        assert.ok(line.includes(c.key), `refusal must name the key: ${line}`);
        assert.ok(line.includes(c.reason), `refusal must state the reason (${c.reason}): ${line}`);
        assert.ok(line.includes("unquoted"), `refusal must state the fix: ${line}`);
        assert.ok(line.includes("re-run"), `refusal must state the fix: ${line}`);
        const secret = c.env.match(/ghp_valid_token|sk_valid_key/);
        if (secret) assert.ok(!r.stderr.includes(secret[0]) && !r.stdout.includes(secret[0]), "the value must never be echoed");
        assert.deepEqual(npxLog(dir), [], "the image build must never be invoked on a bad .env");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }
}

for (const c of CASES) {
  test(`refusal text is identical between the AFK and interactive launchers / ${c.name}`, () => {
    const a = sandbox(c.env);
    const t = sandbox(c.env);
    try {
      const la = launch(a, "afk.sh");
      const lt = launch(t, "tui.sh");
      assert.equal(refusalLine(la), refusalLine(lt), "refusal wording must be single-sourced in the module");
      assert.match(refusalLine(la), /ERROR: /, "the module owns the refusal rendering in both launchers");
    } finally {
      rmSync(a, { recursive: true, force: true });
      rmSync(t, { recursive: true, force: true });
    }
  });
}

// --- empty-string apiKey: launcher parity with the installer (#113) --------
// The installer's parse owner refuses an empty-string credential
// (empty_credential — pi rejects the entire file at run start). The AFK
// launcher's baked-copy collector treated "" as "no credential declared",
// so a hand-edited models.json passed the gate, got baked and failed only
// at AFK run start — fail-late where the GLOSSARY promises fail-early.
// The keyless sentinel and an absent apiKey field stay verbatim, non-fatal.

const MODELS_EMPTY_ZETA = JSON.stringify({
  providers: {
    greenpt: { baseUrl: "https://example.invalid", apiKey: "${GREENPT_API_KEY}", models: [] },
    kapitsa: { baseUrl: "https://example.invalid", apiKey: "${KAPITSA_API_KEY}", models: [] },
    tensorx: { baseUrl: "https://example.invalid", apiKey: "${TENSORX_API_KEY}", models: [] },
    zeta: { baseUrl: "https://example.invalid", apiKey: "", models: [] },
  },
});

const MODELS_EMPTY_GREENPT = JSON.stringify({
  providers: {
    greenpt: { baseUrl: "https://example.invalid", apiKey: "", models: [] },
    kapitsa: { baseUrl: "https://example.invalid", apiKey: "${KAPITSA_API_KEY}", models: [] },
    tensorx: { baseUrl: "https://example.invalid", apiKey: "${TENSORX_API_KEY}", models: [] },
  },
});

const MODELS_SOFT_SHAPES = JSON.stringify({
  providers: {
    greenpt: { baseUrl: "https://example.invalid", apiKey: "${GREENPT_API_KEY}", models: [] },
    kapitsa: { baseUrl: "https://example.invalid", apiKey: "${KAPITSA_API_KEY}", models: [] },
    tensorx: { baseUrl: "https://example.invalid", apiKey: "${TENSORX_API_KEY}", models: [] },
    zeta: { baseUrl: "https://example.invalid", apiKey: "no key required", models: [] },
    omega: { baseUrl: "https://example.invalid", models: [] },
  },
});

test("#113: empty-string apiKey on a third provider refuses BEFORE any build (red: it baked and failed at run start)", () => {
  const dir = sandbox("GREENPT_API_KEY=sk_valid_key\nKAPITSA_API_KEY=sk_valid_kapitsa_key\nTENSORX_API_KEY=sk_valid_tensorx_key\nGH_TOKEN=ghp_valid_token\n");
  try {
    writeFileSync(join(dir, ".sandcastle", "models.json"), MODELS_EMPTY_ZETA);
    // Stale hash → the launcher WOULD take the build branch; the refusal must
    // preempt it (that is the fail-early promise under test).
    writeFileSync(join(dir, ".sandcastle", ".image-build-hash-afk"), "stale\n");
    const r = launch(dir, "afk.sh");
    assert.equal(r.status, 1, `expected refusal, got rc=${r.status}; stderr: ${r.stderr}`);
    const line = refusalLine(r);
    assert.ok(line, "refusal must go to stderr as an ERROR line");
    assert.match(line, /empty-string apiKey/, `refusal must name the class: ${line}`);
    assert.match(line, /zeta/, "refusal must name the provider");
    assert.match(line, /before any image build/, "refusal must state the fail-early guarantee");
    assert.match(line, /re-run/, "refusal must state the fix");
    const dlog = existsSync(join(dir, "docker.log")) ? readFileSync(join(dir, "docker.log"), "utf8") : "";
    assert.ok(!/^build /m.test(dlog), `the image build must never be invoked on an empty credential: ${dlog}`);
    assert.deepEqual(npxLog(dir), [], "the runner must never exec");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#113: empty-string apiKey on an expected provider refuses with the empty-string message, not the three-way drift one", () => {
  // greenpt.apiKey = "" starves the DECLARED collector, so the three-way
  // equality would refuse with its misleading refs message; the precise
  // empty-string check must win (it runs first).
  const dir = sandbox("GREENPT_API_KEY=sk_valid_key\nKAPITSA_API_KEY=sk_valid_kapitsa_key\nTENSORX_API_KEY=sk_valid_tensorx_key\nGH_TOKEN=ghp_valid_token\n");
  try {
    writeFileSync(join(dir, ".sandcastle", "models.json"), MODELS_EMPTY_GREENPT);
    const r = launch(dir, "afk.sh");
    assert.equal(r.status, 1, `expected refusal, got rc=${r.status}; stderr: ${r.stderr}`);
    const line = refusalLine(r);
    assert.match(line, /empty-string apiKey/, `the empty-string classification must win: ${line}`);
    assert.match(line, /greenpt/, "refusal must name the provider");
    assert.ok(!line.includes("declares key refs"), "the three-way drift message must not fire for an empty credential");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#113: keyless sentinel and absent-field providers stay non-fatal — gate passes, runner execs", () => {
  const dir = sandbox("GREENPT_API_KEY=sk_valid_key\nKAPITSA_API_KEY=sk_valid_kapitsa_key\nTENSORX_API_KEY=sk_valid_tensorx_key\nGH_TOKEN=ghp_valid_token\n");
  try {
    writeFileSync(join(dir, ".sandcastle", "models.json"), MODELS_SOFT_SHAPES);
    // Keep the build-skip honest: the image hash covers Dockerfile.afk +
    // entrypoint.sh (ADR-0007: config is mounted, never an input), exactly as
    // the launcher computes it — otherwise the build branch (and its smoke
    // test against the docker stub) would fire.
    writeFileSync(join(dir, ".sandcastle", ".image-build-hash-afk"), sha256(DF_AFK + EPI) + "\n");
    const r = launch(dir, "afk.sh");
    assert.equal(r.status, 0, `expected launch, got rc=${r.status}; stderr: ${r.stderr}`);
    assert.ok(!refusalLine(r), "no refusal for the soft shapes (#91: copied verbatim, reported, never fatal)");
    assert.deepEqual(npxLog(dir), ["--yes tsx .sandcastle/main.mts"], "the runner is exec'd as before");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- TUI launcher empty-string parity with #113 (sibling adapter, #124) ----
// Same value class as the AFK hole 6f27ffb fixed: tui.sh's DECLARED
// collector treats "" as "no credential declared", so an empty-string
// apiKey passed the only check it had (the three-way equality) — either
// starving it into the misleading refs message (expected provider) or
// baking the broken file and failing at interactive start (third
// provider). The refusal runs BEFORE any image build, with the #113
// wording; soft shapes stay verbatim, non-fatal.

test("#124: empty-string apiKey on a third provider refuses BEFORE any build (red: it baked and failed at TUI start)", () => {
  const dir = sandbox("GREENPT_API_KEY=sk_valid_key\nKAPITSA_API_KEY=sk_valid_kapitsa_key\nTENSORX_API_KEY=sk_valid_tensorx_key\nGH_TOKEN=ghp_valid_token\n");
  try {
    writeFileSync(join(dir, ".sandcastle", "models.json"), MODELS_EMPTY_ZETA);
    // Stale hash → the launcher WOULD take the build branch; the refusal must
    // preempt it (that is the fail-early promise under test).
    writeFileSync(join(dir, ".sandcastle", ".image-build-hash"), "stale\n");
    const r = launch(dir, "tui.sh");
    assert.equal(r.status, 1, `expected refusal, got rc=${r.status}; stderr: ${r.stderr}`);
    const line = refusalLine(r);
    assert.ok(line, "refusal must go to stderr as an ERROR line");
    assert.match(line, /empty-string apiKey/, `refusal must name the class: ${line}`);
    assert.match(line, /zeta/, "refusal must name the provider");
    assert.match(line, /before any image build/, "refusal must state the fail-early guarantee");
    assert.match(line, /re-run/, "refusal must state the fix");
    const dlog = existsSync(join(dir, "docker.log")) ? readFileSync(join(dir, "docker.log"), "utf8") : "";
    assert.ok(!/build/.test(dlog), `the image build must never be invoked on an empty credential: ${dlog}`);
    assert.deepEqual(npxLog(dir), [], "the runner must never exec");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#124: empty-string apiKey on an expected provider refuses with the empty-string message, not the three-way drift one", () => {
  const dir = sandbox("GREENPT_API_KEY=sk_valid_key\nKAPITSA_API_KEY=sk_valid_kapitsa_key\nTENSORX_API_KEY=sk_valid_tensorx_key\nGH_TOKEN=ghp_valid_token\n");
  try {
    writeFileSync(join(dir, ".sandcastle", "models.json"), MODELS_EMPTY_GREENPT);
    const r = launch(dir, "tui.sh");
    assert.equal(r.status, 1, `expected refusal, got rc=${r.status}; stderr: ${r.stderr}`);
    const line = refusalLine(r);
    assert.match(line, /empty-string apiKey/, `the empty-string classification must win: ${line}`);
    assert.match(line, /greenpt/, "refusal must name the provider");
    assert.ok(!line.includes("declares key refs"), "the three-way drift message must not fire for an empty credential");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#124: keyless sentinel and absent-field providers stay non-fatal — gate passes, runner execs", () => {
  const dir = sandbox("GREENPT_API_KEY=sk_valid_key\nKAPITSA_API_KEY=sk_valid_kapitsa_key\nTENSORX_API_KEY=sk_valid_tensorx_key\nGH_TOKEN=ghp_valid_token\n");
  try {
    writeFileSync(join(dir, ".sandcastle", "models.json"), MODELS_SOFT_SHAPES);
    // Keep the build-skip honest: the image hash covers Dockerfile +
    // entrypoint.sh (ADR-0007: config is mounted, never an input), exactly as
    // the launcher computes it — otherwise the build branch (and its smoke
    // test against the docker stub) would fire.
    writeFileSync(join(dir, ".sandcastle", ".image-build-hash"), sha256(DF + EPI) + "\n");
    const r = launch(dir, "tui.sh");
    assert.equal(r.status, 0, `expected launch, got rc=${r.status}; stderr: ${r.stderr}`);
    assert.ok(!refusalLine(r), "no refusal for the soft shapes (#91: copied verbatim, reported, never fatal)");
    assert.deepEqual(npxLog(dir), ["--yes tsx .sandcastle/tui.mts"], "the runner is exec'd as before");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- .env 0600: fail-closed launcher parity (#126, promoting #114) ---------
// The installer repairs (chmod 600 every run); the launchers cannot edit
// .env, so they REFUSE via the module's env_check_permissions — same rule,
// same wording, three adapters.

test("#126: a non-0600 .env refuses the launch at BOTH launchers (was warn-only, #114)", () => {
  for (const script of ["afk.sh", "tui.sh"]) {
    const dir = sandbox("GREENPT_API_KEY=sk_valid_key\nTENSORX_API_KEY=sk_valid_tensorx_key\nGH_TOKEN=ghp_valid_token\n");
    try {
      chmodSync(join(dir, ".sandcastle", ".env"), 0o644); // world-readable: the hygiene the rule exists for
      const r = launch(dir, script);
      assert.equal(r.status, 1, `${script} must refuse a world-readable .env; stderr: ${r.stderr}`);
      const line = refusalLine(r);
      assert.match(line, /^ERROR: /, `${script}'s refusal comes from the module's rendering`);
      assert.match(line, /is not 0600 — chmod 600/, "the refusal must name the rule and the fix");
      assert.ok(!r.stderr.includes("sk_valid_key") && !r.stdout.includes("sk_valid_key"), "the value must never be echoed");
      assert.deepEqual(npxLog(dir), [], "no build, no run — the refusal is pre-flight");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("#126: the two launchers' 0600 refusals are word-identical (module-owned, cannot drift)", () => {
  const env = "GREENPT_API_KEY=sk_valid_key\nTENSORX_API_KEY=sk_valid_tensorx_key\nGH_TOKEN=ghp_valid_token\n";
  const a = sandbox(env);
  const t = sandbox(env);
  try {
    chmodSync(join(a, ".sandcastle", ".env"), 0o644);
    chmodSync(join(t, ".sandcastle", ".env"), 0o644);
    const la = launch(a, "afk.sh");
    const lt = launch(t, "tui.sh");
    const wa = (la.stderr || "").split("\n").map((l) => l.replace(/\x1b\[[0-9;]*m/g, "")).find((l) => l.includes("is not 0600"));
    const wt = (lt.stderr || "").split("\n").map((l) => l.replace(/\x1b\[[0-9;]*m/g, "")).find((l) => l.includes("is not 0600"));
    assert.ok(wa && wt, "both launchers must refuse");
    assert.equal(wa.trim(), wt.trim(), "the wording lives only in the module");
  } finally {
    rmSync(a, { recursive: true, force: true });
    rmSync(t, { recursive: true, force: true });
  }
});

// --- #219: the launcher-scoped gate at the two entry points -----------------
// TAILSCALE_AUTHKEY is REQUIRED by bin/tui.sh (its sandbox joins the tailnet)
// and required-by-NONE in bin/afk.sh (D5: afk.sh excluded — the AFK image
// ships no tailscale). Same .env, opposite outcomes: the tui launcher
// refuses pre-build with the module's canonical wording; the AFK launcher
// proceeds to exec the runner. That asymmetry IS the launcher-scoping
// contract; the module-level wording tests live in envcheck.test.mjs.

test("#219: missing TAILSCALE_AUTHKEY refuses bin/tui.sh BEFORE any build — value never echoed", () => {
  const dir = sandbox("GREENPT_API_KEY=sk_valid_key\nKAPITSA_API_KEY=sk_valid_kapitsa_key\nTENSORX_API_KEY=sk_valid_tensorx_key\nGH_TOKEN=ghp_valid_token\n");
  try {
    // Explicit .env WITHOUT the key — overrides sandbox()'s default append
    // (which exists so the pre-#219 tests don't trip over the new gate).
    setEnv(dir, "GREENPT_API_KEY=sk_valid_key\nKAPITSA_API_KEY=sk_valid_kapitsa_key\nTENSORX_API_KEY=sk_valid_tensorx_key\nGH_TOKEN=ghp_valid_token\n");
    // Stale hash → the launcher WOULD take the build branch; the refusal must
    // preempt it (fail-early, D3).
    writeFileSync(join(dir, ".sandcastle", ".image-build-hash"), "stale\n");
    const r = launch(dir, "tui.sh");
    assert.equal(r.status, 1, `expected refusal, got rc=${r.status}; stderr: ${r.stderr}`);
    const line = refusalLine(r);
    assert.ok(line, "refusal must go to stderr as an ERROR line");
    assert.match(line, /TAILSCALE_AUTHKEY is missing from/);
    assert.match(line, /paste the real key/);
    assert.match(line, /re-run/, "refusal must state the fix");
    const dlog = existsSync(join(dir, "docker.log")) ? readFileSync(join(dir, "docker.log"), "utf8") : "";
    assert.ok(!/^build /m.test(dlog), `the image build must never be invoked on a missing launcher key: ${dlog}`);
    assert.deepEqual(npxLog(dir), [], "the runner must never exec");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#219: the SAME .env launches bin/afk.sh — the key is required by the tui launcher alone (D5)", () => {
  const dir = sandbox("GREENPT_API_KEY=sk_valid_key\nKAPITSA_API_KEY=sk_valid_kapitsa_key\nTENSORX_API_KEY=sk_valid_tensorx_key\nGH_TOKEN=ghp_valid_token\n");
  try {
    const r = launch(dir, "afk.sh");
    assert.equal(r.status, 0, `afk.sh must launch without TAILSCALE_AUTHKEY: ${r.stderr}`);
    assert.ok(!r.stderr.includes("TAILSCALE_AUTHKEY"), "afk.sh must not mention the tui-scoped key");
    assert.deepEqual(npxLog(dir), ["--yes tsx .sandcastle/main.mts"], "the runner is exec'd; no refusal");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- valid .env: preflight passes, launch proceeds exactly as before --------

test("valid keys → afk.sh passes the gate and execs the runner (no build)", () => {
  const dir = sandbox("GREENPT_API_KEY=sk_valid_key\nKAPITSA_API_KEY=sk_valid_kapitsa_key\nTENSORX_API_KEY=sk_valid_tensorx_key\nGH_TOKEN=ghp_valid_token\n");
  try {
    const r = launch(dir, "afk.sh");
    assert.equal(r.status, 0, `expected launch, got rc=${r.status}; stderr: ${r.stderr}`);
    assert.ok(!refusalLine(r), "no refusal on a valid .env");
    assert.deepEqual(npxLog(dir), ["--yes tsx .sandcastle/main.mts"], "the runner is exec'd; the build is never invoked");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("valid keys → tui.sh passes the gate and execs the runner (no build)", () => {
  const dir = sandbox("GREENPT_API_KEY=sk_valid_key\nKAPITSA_API_KEY=sk_valid_kapitsa_key\nTENSORX_API_KEY=sk_valid_tensorx_key\nGH_TOKEN=ghp_valid_token\n");
  try {
    const r = launch(dir, "tui.sh");
    assert.equal(r.status, 0, `expected launch, got rc=${r.status}; stderr: ${r.stderr}`);
    assert.ok(!refusalLine(r), "no refusal on a valid .env");
    assert.deepEqual(npxLog(dir), ["--yes tsx .sandcastle/tui.mts"], "the runner is exec'd; the build is never invoked");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#126: an absent .env refuses the launch at BOTH launchers with the module's absent-file wording", () => {
  // env_check_permissions owns the absent-file refusal in both adapters —
  // one canonical wording (was: afk.sh's own die + tui.sh's first-missing-key
  // classification).
  const expected = /missing — copy \.sandcastle\/\.env\.example/;
  for (const script of ["afk.sh", "tui.sh"]) {
    const dir = sandbox(null);
    try {
      const r = launch(dir, script);
      assert.equal(r.status, 1, `${script} must refuse without .env`);
      assert.match(refusalLine(r), expected);
      assert.match(refusalLine(r), /re-run/, "the refusal must state the fix");
      assert.deepEqual(npxLog(dir), [], "no build on a missing .env");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

// --- structural guards: template ↔ committed launcher ------------------------

function templateBody() {
  return readFileSync(TPL_TUI_SH, "utf8");
}

// #138: the lockstep renders need provider names, and `.sandcastle/models.json`
// is machine-local (gitignored). The committed fixture is the canonical shape;
// a provisioned checkout renders from its own file too, so neither can drift.
function modelsCandidates(root) {
  return [".sandcastle/models.json", "test/fixtures/models.json"].filter((p) => existsSync(join(root, p)));
}

test("committed bin/tui.sh stays byte-identical to the RENDERED installer template (lockstep)", () => {
  // #90: the template's required-key list is a placeholder baked at render
  // time from the parse owner (bin/lib/providerkeys.sh). Render with the
  // names the owner derives from THIS repo's own models.json — the same
  // value the installer would pass — and require byte equality with the
  // committed launcher (the old raw-bytes pin, carried to the new seam).
  //
  // #138: models.json is gitignored, so a fresh clone has none and the suite
  // went red on a clean checkout. The committed fixture carries the canonical
  // shape, and BOTH files are rendered where both exist — so the fixture
  // cannot drift from the launcher the installer actually ships.
  const candidates = modelsCandidates(ROOT);
  assert.ok(candidates.length > 0, "no models.json to render from — the committed fixture must exist");
  for (const models of candidates) {
    const r = spawnSync(
      "bash",
      [
        "-c",
        'set -euo pipefail\n' +
        'cd "$1"\n' +
        'SCRATCH="$(mktemp -d)"\n' +
        'trap \'rm -rf "$SCRATCH"\' EXIT\n' +
        'source bin/lib/render.sh\n' +
        'source bin/lib/sentences.sh\n' +
        'source bin/lib/providerkeys.sh\n' +
        'pk_parse "$2"\n' +
        '[[ -z "$PK_REFUSAL_TEXT" && -n "$PK_REQUIRED_LIST" ]] || { echo "$2 is not provisionable: $PK_REFUSAL_TEXT" >&2; exit 1; }\n' +
        'render_template "$SCRATCH/tui.sh.rendered" bin/lib/tpl/tui.sh.tpl "PROVIDER_KEY_NAMES=$PK_REQUIRED_LIST" "${SENTENCE_ARGS[@]}"\n' +
        'cmp "$SCRATCH/tui.sh.rendered" bin/tui.sh\n',
        "lockstep", ROOT, models,
      ],
      { encoding: "utf8" },
    );
    assert.equal(r.status, 0, `live launcher and rendered template diverged (${models}): ${r.stderr}`);
  }
});

test("template + committed launcher: gate module sourced, every copied key required, naive grep gone", () => {
  const body = templateBody();
  const live = readFileSync(TUI_SH, "utf8");
  // The template takes the provider names from the render value (#90); the
  // committed launcher carries the rendered (this repo's) names. The checks
  // themselves are module-owned calls in a fixed order (#126).
  assert.match(body, /env_require_provider_keys "\$ENVF" __PROVIDER_KEY_NAMES__/, "the template must bake the names from PROVIDER_KEY_NAMES");
  assert.match(body, /env_assert_key_agreement "\$MODELS" __PROVIDER_KEY_NAMES__/, "the template must call the module-owned agreement check (#126)");
  assert.ok(!body.includes("env_require_provider_keys \"$ENVF\" GREENPT_API_KEY"), "the template must not hardcode the credential-name list");
  assert.match(live, /env_require_provider_keys "\$ENVF" GREENPT_API_KEY KAPITSA_API_KEY TENSORX_API_KEY/, "the committed launcher must carry the rendered names");
  assert.match(live, /env_assert_key_agreement "\$MODELS" GREENPT_API_KEY KAPITSA_API_KEY TENSORX_API_KEY/, "the committed launcher must call the module-owned agreement check (#126)");
  for (const [name, src] of [["template", body], ["committed tui.sh", live]]) {
    assert.match(src, /source bin\/lib\/envcheck\.sh/, `${name} must source the gate module`);
    assert.match(src, /env_check_permissions "\$ENVF"/, `${name} must gate permissions via the module (#126)`);
    assert.match(src, /env_require_key "\$ENVF" GH_TOKEN/, `${name} must keep GH_TOKEN's separate byte-identical refusal`);
    assert.match(src, /env_require_launcher_keys "\$ENVF" TAILSCALE_AUTHKEY/, `${name} must declare the launcher-scoped TAILSCALE_AUTHKEY gate (#219, D3)`);
    assert.ok(!src.includes("for k in"), `${name} must not keep the die-on-first key loop (#126: collect-all + separate GH_TOKEN)`);
    assert.ok(!src.includes("grep -q '^GREENPT_API_KEY"), `${name} must not carry the naive grep`);
    assert.ok(!src.includes("has no key"), `${name} must not carry the old warn-only block`);
  }
});

test("committed bin/afk.sh (the other adapter) also requires every copied key via the module", () => {
  const src = readFileSync(AFK_SH, "utf8");
  assert.match(src, /env_require_provider_keys "\$ENVF" GREENPT_API_KEY KAPITSA_API_KEY TENSORX_API_KEY/);
  assert.match(src, /env_require_key "\$ENVF" GH_TOKEN/);
  assert.match(src, /env_assert_key_agreement "\$MODELS" GREENPT_API_KEY KAPITSA_API_KEY TENSORX_API_KEY/);
  assert.ok(!src.includes("for k in"), "no die-on-first key loop in the AFK launcher (#126)");
});

// --- ADR-0010 render-stamp guard, launcher level ----------------------------
// The unit tests (test/pimirror.test.mjs) prove pimirror_stamp_ok's rc and
// message; this proves the LAUNCHER wiring: a stale or missing stamp must
// refuse the launch with the re-provision remedy BEFORE the re-pin, the hash
// gate, docker, or the runner — the exact ordering that makes the guard
// able to catch a pull that changed a template without a re-provision.
test("ADR-0010: stale/missing render stamp refuses the launch before any re-pin or build", () => {
  for (const [label, content] of [
    ["stale stamp (foreign template hash)", DF.replace(tplSha("Dockerfile.tpl"), "b".repeat(64))],
    ["missing stamp (pre-stamp installer render)", DF.replace(stamp("Dockerfile.tpl"), "")],
  ]) {
    const dir = sandbox("GREENPT_API_KEY=sk_valid_key\nKAPITSA_API_KEY=sk_valid_kapitsa_key\nTENSORX_API_KEY=sk_valid_tensorx_key\nGH_TOKEN=ghp_valid_token\n");
    try {
      writeFileSync(join(dir, ".sandcastle", "Dockerfile"), content);
      const r = launch(dir, "tui.sh");
      assert.notEqual(r.status, 0, `${label}: the launch must refuse`);
      assert.match(r.stderr, /rendered from an older template/, `${label}: the refusal names the drift`);
      assert.match(r.stderr, /bin\/init-repo\.sh/, `${label}: the refusal carries the remedy`);
      assert.deepEqual(npxLog(dir), [], `${label}: no build, no runner — the refusal precedes everything`);
      // The seeded Dockerfile bytes must be untouched: the refusal fires
      // before pimirror_refresh could rewrite the install lines in place.
      assert.equal(readFileSync(join(dir, ".sandcastle", "Dockerfile"), "utf8"), content, `${label}: no re-pin happened either`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});
