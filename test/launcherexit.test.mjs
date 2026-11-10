import { test } from "node:test";
import assert from "node:assert/strict";
import { execSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, closeSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const TUI_SH = resolve(ROOT, "bin", "tui.sh");
const AFK_SH = resolve(ROOT, "bin", "afk.sh");

const sha256 = (s) => createHash("sha256").update(s).digest("hex");
const TUI_MTS = 'import { interactive } from "@ai-hero/sandcastle";\ninteractive({ docker: { imageName: "sandcastle:launcherexit" } });\n';
const MAIN_MTS = 'const AFK_AGENT = pi("greenpt/glm-5.3-flash:medium");\nrun({ docker: { imageName: "sandcastle:launcherexit-afk" } });\n';
import { tplSha } from "./lib/tplsha.mjs";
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
const EPI = "#!/bin/sh\nexec \"$@\"\n";
const MODELS = JSON.stringify({
  providers: {
    greenpt: { baseUrl: "https://example.invalid", apiKey: "no key required", models: [] },
    kapitsa: { baseUrl: "https://example.invalid", apiKey: "no key required", models: [] },
    tensorx: { baseUrl: "https://example.invalid", apiKey: "no key required", models: [] },
  },
});

function sandbox() {
  const dir = mkdtempSync(join(tmpdir(), "launcherexit-"));
  execSync("git init -q -b main && git -c user.email=t@t -c user.name=t commit --allow-empty -q -m init", { cwd: dir, stdio: "ignore" });
  mkdirSync(join(dir, "bin", "lib"), { recursive: true });
  mkdirSync(join(dir, ".sandcastle"), { recursive: true });
  mkdirSync(join(dir, "stub"));
  for (const m of ["envcheck", "gitleakspin", "herdrrelease", "imagebuild", "pimirror", "nodedeps", "tsname", "launcherlib", "afksync"]) {
    copyFileSync(resolve(ROOT, "bin", "lib", `${m}.sh`), join(dir, "bin", "lib", `${m}.sh`));
  }
  copyFileSync(TUI_SH, join(dir, "bin", "tui.sh"));
  copyFileSync(AFK_SH, join(dir, "bin", "afk.sh"));
  chmodSync(join(dir, "bin", "tui.sh"), 0o755);
  chmodSync(join(dir, "bin", "afk.sh"), 0o755);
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
  const curlStub = join(dir, "stub", "curl");
  writeFileSync(curlStub, '#!/usr/bin/env bash\nexit 22\n');
  chmodSync(curlStub, 0o755);
  const ghStub = join(dir, "stub", "gh");
  writeFileSync(ghStub, '#!/usr/bin/env bash\nprintf "%s\\n" "$*" >> "$GH_LOG"\nexit 0\n');
  chmodSync(ghStub, 0o755);
  writeFileSync(join(dir, ".sandcastle", "tui.mts"), TUI_MTS);
  writeFileSync(join(dir, ".sandcastle", "main.mts"), MAIN_MTS);
  writeFileSync(join(dir, ".sandcastle", "Dockerfile"), DF);
  writeFileSync(join(dir, ".sandcastle", "Dockerfile.afk"), DF_AFK);
  writeFileSync(join(dir, ".sandcastle", "entrypoint.sh"), EPI);
  chmodSync(join(dir, ".sandcastle", "entrypoint.sh"), 0o755);
  for (const mod of ["afklock.mjs", "afksync.mjs", "proxylifecycle.mjs", "forwards.mjs"]) {
    copyFileSync(resolve(ROOT, ".sandcastle", mod), join(dir, ".sandcastle", mod));
  }
  writeFileSync(join(dir, ".sandcastle", "models.json"), MODELS);
  writeFileSync(join(dir, ".sandcastle", "prompt.md"), "gh issue list\n");
  writeFileSync(join(dir, ".sandcastle", ".image-build-hash"), sha256(DF + EPI) + "\n");
  writeFileSync(join(dir, ".sandcastle", ".image-build-hash-afk"), sha256(DF_AFK + EPI) + "\n");
  const home = join(dir, "home");
  mkdirSync(join(home, ".pi", "agent", "npm", "node_modules", "pi-web-access"), { recursive: true });
  const store = join(home, ".sandcastle-secrets");
  mkdirSync(store, { recursive: true });
  writeFileSync(join(store, "providers.json"), JSON.stringify({
    version: 1,
    providers: {
      greenpt: { upstream: "https://example.invalid/v1", port: 18434, apiKeyEnv: "GREENPT_API_KEY" },
      kapitsa: { upstream: "https://example.invalid/v1", port: 18435, apiKeyEnv: "KAPITSA_API_KEY" },
      tensorx: { upstream: "https://example.invalid/v1", port: 18436, apiKeyEnv: "TENSORX_API_KEY" },
    },
  }));
  writeFileSync(join(store, "provider-keys.env"), "GREENPT_API_KEY=sk_valid_key\nKAPITSA_API_KEY=sk_valid_kapitsa_key\nTENSORX_API_KEY=sk_valid_tensorx_key\n");
  chmodSync(join(store, "provider-keys.env"), 0o600);
  writeFileSync(join(store, "forwards.env"), "GH_TOKEN=ghp_valid_token\nTAILSCALE_AUTHKEY=tskey-auth-sandbox-fixture-value\n");
  chmodSync(join(store, "forwards.env"), 0o600);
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
  return dir;
}

function launch(dir, script, extraEnv = {}, extraArgs = []) {
  const outPath = join(dir, "spawn-stdout.txt");
  const errPath = join(dir, "spawn-stderr.txt");
  const outFd = openSync(outPath, "w");
  const errFd = openSync(errPath, "w");
  let r;
  try {
    r = spawnSync("bash", [join(dir, "bin", script), ...extraArgs], {
      encoding: "utf8",
      cwd: dir,
      timeout: 60000,
      stdio: ["ignore", outFd, errFd],
      env: {
        ...process.env,
        HOME: join(dir, "home"),
        PATH: `${join(dir, "stub")}:${process.env.PATH}`,
        DOCKER_LOG: join(dir, "docker.log"),
        NPX_LOG: join(dir, "npx.log"),
        GH_LOG: join(dir, "gh.log"),
        HERDR_PANE_ID: "",
        HERDR_ENV: "",
        ...extraEnv,
      },
    });
  } finally {
    closeSync(outFd);
    closeSync(errFd);
  }
  r.stdout = readFileSync(outPath, "utf8");
  r.stderr = readFileSync(errPath, "utf8");
  return r;
}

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


test("#167 tui passthrough: the runner's status IS the launcher's (exec is load-bearing)", () => {
  const dir = sandbox();
  try {
    const r = launch(dir, "tui.sh", { NPX_EXIT: "7" });
    assert.equal(r.status, 7, `expected the runner's status through exec, got rc=${r.status}; stderr: ${r.stderr}`);
    assert.deepEqual(npxLog(dir), ["--yes tsx .sandcastle/tui.mts"], "build skipped (seeded hash + pi-state); the runner was exec'd");
    assert.ok(!refusalLine(r), "no refusal on the happy path");
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 100, retryDelay: 200 });
  }
});


test("#167 afk launcher-owned refusal exits 1 (main.mts missing — bin/afk.sh's die)", () => {
  const dir = sandbox();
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
    rmSync(dir, { recursive: true, force: true, maxRetries: 100, retryDelay: 200 });
  }
});

test("#167 tui launcher-owned refusal exits 1 (tui.mts missing — bin/tui.sh's ERROR+exit)", () => {
  const dir = sandbox();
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
    rmSync(dir, { recursive: true, force: true, maxRetries: 100, retryDelay: 200 });
  }
});


test("#167 afk smoke failure exits 1 and the die legend names the whole matrix (gh=2 perms=3 entrypoint=4 git credential=5 gitleaks=6)", () => {
  const dir = sandbox();
  try {
    writeFileSync(join(dir, ".sandcastle", ".image-build-hash-afk"), "stale\n");
    const r = launch(dir, "afk.sh");
    assert.equal(r.status, 1, `expected smoke-failure rc=1, got rc=${r.status}; stderr: ${r.stderr}`);
    const line = refusalLine(r);
    assert.ok(line, "the smoke die must go to stderr as an ERROR line");
    assert.ok(line.includes("smoke test failed"), `the refusal must be the smoke die: ${line}`);
    for (const code of ["gh=2", "perms=3", "entrypoint=4", "git credential=5", "gitleaks=6"]) {
      assert.ok(line.includes(code), `the legend must name ${code}: ${line}`);
    }
    assert.deepEqual(
      npxLog(dir).filter((l) => l.includes("tsx")),
      [],
      "the runner never execs — the smoke gate stops the launch after the build",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 100, retryDelay: 200 });
  }
});


const stripComments = (src) => src.replace(/^[ \t]*#.*$/gm, "");

test("#167 structural probe→code pin: gh→2, perms→3, entrypoint→4, git credential→5 (mapping only, order-free)", () => {
  const lib = stripComments(readFileSync(resolve(ROOT, "bin", "lib", "imagebuild.sh"), "utf8"));
  const matrix = lib.slice(lib.indexOf("image_smoke_afk() {"), lib.indexOf("image_ensure() {"));
  assert.ok(matrix.length > 0, "the shared credential-matrix battery must live in imagebuild.sh (#283)");
  assert.match(matrix, /gh --version[^\n]*\|\| exit 2\b/, "the gh probe must refuse with 2");
  assert.match(matrix, /test -x \/usr\/local\/bin\/sandcastle-entrypoint\.sh[^\n]*\|\| exit 4\b/, "the entrypoint probe must refuse with 4");
  assert.match(matrix, /test -w \/home\/agent\/\.pi\/agent[^\n]*\|\| exit 3\b/, "the perms probe must refuse with 3");
  const credProbes = matrix.split("\n").filter((l) => /git-credential-sandcastle|credential\.helper|insteadof/.test(l));
  assert.ok(credProbes.length >= 4, `the git-credential probe matrix must be present (${credProbes.length} lines)`);
  for (const l of credProbes) {
    assert.match(l, /exit 5\b/, `every git-credential probe must refuse with 5: ${l.trim()}`);
  }
  const launcher = stripComments(readFileSync(AFK_SH, "utf8"));
  assert.match(launcher, /launcher_ensure_image/, "the AFK launcher must delegate to the shared ensure");
  const ll = stripComments(readFileSync(resolve(ROOT, "bin", "lib", "launcherlib.sh"), "utf8"));
  assert.match(ll, /IMAGE_SMOKE=image_smoke_afk image_ensure/, "the shared preflight must wire the shared matrix battery");
});

test("#236 tui: --attach exports TUI_ATTACH=1 to the runner; a plain run never does (even with a stale ambient export)", () => {
  const dir = sandbox();
  const dump = join(dir, "env-dump.txt");
  const plain = launch(dir, "tui.sh", { NPX_ENV_DUMP: dump, TUI_ATTACH: "1" });
  assert.equal(plain.status, 0, plain.stderr);
  assert.doesNotMatch(readFileSync(dump, "utf8"), /^TUI_ATTACH=1$/m, "a plain run must not opt into the attach — not even via a stale ambient export");
  const attach = launch(dir, "tui.sh", { NPX_ENV_DUMP: dump }, ["--attach"]);
  assert.equal(attach.status, 0, attach.stderr);
  assert.match(readFileSync(dump, "utf8"), /^TUI_ATTACH=1$/m);
});

test("#236 tui: --attach composes with resume flags — both ride along (flags apply on fallthrough)", () => {
  const dir = sandbox();
  const dump = join(dir, "env-dump.txt");
  const r = launch(dir, "tui.sh", { NPX_ENV_DUMP: dump }, ["--attach", "-c"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(readFileSync(dump, "utf8"), /^TUI_ATTACH=1$/m, "--attach must still opt in");
  assert.match(npxLog(dir).at(-1), /-c$/, "-c must be forwarded so it applies if the fallthrough boot happens");
});

test("#236 tui: -- is verbatim — `-- --attach -c` reaches tui.mts as prompt text, not flags", () => {
  const dir = sandbox();
  const dump = join(dir, "env-dump.txt");
  const r = launch(dir, "tui.sh", { NPX_ENV_DUMP: dump }, ["--", "--attach", "-c"]);
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(readFileSync(dump, "utf8"), /^TUI_ATTACH=1$/m, "nothing before -- may be intercepted");
  const last = npxLog(dir).at(-1);
  assert.match(last, /--attach -c$/, "everything after -- must be forwarded verbatim (prompt text, not flags)");
});
