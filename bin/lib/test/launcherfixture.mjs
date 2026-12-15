import assert from "node:assert/strict";
import { execSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, closeSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { tplSha } from "../../../harness/lib/tplsha.mjs";
import { copyProxyFamily } from "../../../harness/lib/proxymodules.mjs";
import { writeStampValues, seedTsx } from "../../../harness/lib/stampvalues.mjs";
import { cpTree } from "../../../harness/lib/cptree.mjs";
import { spawnBackstopMs } from "../../../harness/lib/spawnbackstop.mjs";

export const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const BIN_LIB = resolve(ROOT, "bin", "lib");
export const sha256 = (s) => createHash("sha256").update(s).digest("hex");
export const rmFixtureSync = (p) => {
  try {
    rmSync(p, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  } catch {
    return;
  }
};
export const stamp = (tpl) => `# render stamp: tpl ${tpl} sha256:${tplSha(tpl)} — template changed? run bin/init-repo.sh\n`;
const PI_PIN = "RUN npm install -g @earendil-works/pi-coding-agent@9.9.9\n";
const ENTRY = "COPY entrypoint.sh /usr/local/bin/sandcastle-entrypoint.sh\n";
export const DF =
  "FROM scratch\n" + PI_PIN +
  'RUN cd /home/agent && for p in "pi-web-access@9.9.9"  ; do pi install "npm:$p" --no-approve || exit 1; done\n' +
  ENTRY + stamp("Dockerfile.tpl");
export const DF_AFK = "FROM scratch\n" + PI_PIN + ENTRY + stamp("Dockerfile.afk.tpl");
export const EPI = '#!/bin/sh\nexec "$@"\n';
const provider = (apiKey) => ({ baseUrl: "https://example.invalid", ...(apiKey === undefined ? {} : { apiKey }), models: [] });
export const modelsJson = (extra = {}) => JSON.stringify({
  providers: { greenpt: provider("no key required"), kapitsa: provider("no key required"), tensorx: provider("no key required"), ...extra },
});
export const MODELS = modelsJson();
export const MODELS_EMPTY_ZETA = modelsJson({ zeta: provider("") });
export const MODELS_EMPTY_GREENPT = JSON.stringify({
  providers: { greenpt: provider(""), kapitsa: provider("no key required"), tensorx: provider("no key required") },
});
export const MODELS_SOFT_SHAPES = modelsJson({ zeta: provider("no key required"), omega: provider(undefined) });

const LIB_FILES = ["boundedrun", "envcheck", "gitleakspin", "herdrrelease", "repowisepin", "image/imagebuild", "image/pimirror", "nodedeps", "tsname", "launcherlib", "afksync", "afkreport", "afklogrotate", "afkrunlog", "advisorstage", "secretgate", "seamcontract", "platform", "verdicts"];
const LIB_TREES = ["envchecklib", "image/pimirrorlib", "afkreportlib", "image/imagebuildlib"];

function stub(dir, name, body) {
  const p = join(dir, "stub", name);
  writeFileSync(p, body);
  chmodSync(p, 0o755);
}

function copyLaunchers(dir) {
  mkdirSync(join(dir, "bin", "lib", "image"), { recursive: true });
  for (const m of LIB_FILES) copyFileSync(resolve(BIN_LIB, `${m}.sh`), join(dir, "bin", "lib", `${m}.sh`));
  for (const lib of LIB_TREES) cpTree(resolve(BIN_LIB, lib), join(dir, "bin", "lib", lib), { recursive: true });
  writeStampValues(join(dir, "bin", "lib", "image", "pimirrorlib"));
  copyFileSync(resolve(BIN_LIB, "afklog.awk"), join(dir, "bin", "lib", "afklog.awk"));
  for (const s of ["tui.sh", "afk.sh"]) {
    copyFileSync(resolve(ROOT, "bin", s), join(dir, "bin", s));
    chmodSync(join(dir, "bin", s), 0o755);
  }
}

function writeStubs(dir, dockerBody) {
  mkdirSync(join(dir, "stub"));
  stub(dir, "pi", '#!/usr/bin/env bash\nprintf "%s\\n" "9.9.9"\n');
  stub(dir, "docker", dockerBody);
  stub(dir, "npx", '#!/usr/bin/env bash\nprintf "%s\\n" "$*" >> "$NPX_LOG"\n[[ -n "${NPX_ENV_DUMP:-}" ]] && env > "$NPX_ENV_DUMP"\n[[ -n "${NPX_EXIT:-}" ]] && exit "$NPX_EXIT"\nexit 0\n');
  seedTsx(dir);
  stub(dir, "curl", "#!/usr/bin/env bash\nexit 22\n");
  stub(dir, "gh", '#!/usr/bin/env bash\nprintf "%s\\n" "$*" >> "$GH_LOG"\nexit 0\n');
  stub(dir, "tailscale", '#!/usr/bin/env bash\nprintf \'%s\\n\' \'{"BackendState": "Running"}\'\n');
}

function writeSandcastle(dir) {
  const sc = (f) => join(dir, ".sandcastle", f);
  mkdirSync(join(dir, ".sandcastle"), { recursive: true });
  writeFileSync(sc("tui.mts"), 'import { interactive } from "@ai-hero/sandcastle";\ninteractive({ docker: { imageName: "sandcastle:fixture" } });\n');
  writeFileSync(sc("main.mts"), 'const AFK_AGENT = pi("greenpt/glm-5.3-flash:medium");\nrun({ docker: { imageName: "sandcastle:fixture-afk" } });\n');
  writeFileSync(sc("Dockerfile"), DF);
  writeFileSync(sc("Dockerfile.afk"), DF_AFK);
  writeFileSync(sc("entrypoint.sh"), EPI);
  chmodSync(sc("entrypoint.sh"), 0o755);
  for (const mod of ["afklock.mjs", "afksync.mjs"]) copyFileSync(resolve(ROOT, ".sandcastle", mod), sc(mod));
  copyProxyFamily(join(dir, ".sandcastle"));
  writeFileSync(sc("models.json"), MODELS);
  writeFileSync(sc("prompt.md"), "gh issue list\n");
  writeFileSync(sc(".image-build-hash"), sha256(DF + EPI) + "\n");
  writeFileSync(sc(".image-build-hash-afk"), sha256(DF_AFK + EPI) + "\n");
}

const KEYS = { greenpt: "GREENPT_API_KEY", kapitsa: "KAPITSA_API_KEY", tensorx: "TENSORX_API_KEY" };
const FORWARDS = "GH_TOKEN=ghp_valid_token\n";

function writeStore(home, forwards) {
  const store = join(home, ".sandcastle-secrets");
  mkdirSync(store, { recursive: true });
  const providers = Object.fromEntries(Object.entries(KEYS).map(([n, env], i) => [n, { upstream: `https://api.${n}.invalid/v1`, port: 8081 + i, apiKeyEnv: env }]));
  writeFileSync(join(store, "providers.json"), JSON.stringify({ version: 1, providers }, null, 2) + "\n");
  writeFileSync(join(store, "provider-keys.env"), "GREENPT_API_KEY=sk_valid_key\nKAPITSA_API_KEY=sk_valid_kapitsa_key\nTENSORX_API_KEY=sk_valid_tensorx_key\n");
  chmodSync(join(store, "provider-keys.env"), 0o600);
  if (forwards === null) return;
  writeFileSync(join(store, "forwards.env"), forwards ?? FORWARDS);
  chmodSync(join(store, "forwards.env"), 0o600);
}

function seedPiState(dir, home) {
  const seed = spawnSync("bash", ["-c", 'source "$LIB" && pi_state_write .sandcastle/.pi-state "$(pi_state_manifest .sandcastle/Dockerfile)" && pi_state_write .sandcastle/.pi-state-afk "$(pi_state_manifest .sandcastle/Dockerfile.afk)"', "fixture-pi-state"],
    { cwd: dir, env: { ...process.env, LIB: resolve(BIN_LIB, "image", "imagebuild.sh"), PATH: `${join(dir, "stub")}:${process.env.PATH}`, HOME: home } });
  assert.equal(seed.status, 0, `pi-state seeding failed: ${seed.stderr}`);
}

const DOCKER_LOGGER = '#!/usr/bin/env bash\nprintf "%s\\n" "$*" >> "$DOCKER_LOG"\n';

export function makeLauncherSandbox({ prefix, store = {}, dockerRunFails = false }) {
  const dir = mkdtempSync(join(tmpdir(), `${prefix}-`));
  execSync("git init -q -b main && git -c user.email=t@t -c user.name=t commit --allow-empty -q -m init", { cwd: dir, stdio: "ignore" });
  copyLaunchers(dir);
  writeStubs(dir, DOCKER_LOGGER + (dockerRunFails ? '[[ "$1" == "run" ]] && exit 1\n' : "") + "exit 0\n");
  writeSandcastle(dir);
  const home = join(dir, "home");
  const pw = join(home, ".pi", "agent", "npm", "node_modules", "pi-web-access");
  mkdirSync(pw, { recursive: true });
  writeFileSync(join(pw, "package.json"), JSON.stringify({ name: "pi-web-access", version: "9.9.9" }) + "\n");
  if (store.store !== null) writeStore(home, store.forwards);
  seedPiState(dir, home);
  return dir;
}

export function launchScript(dir, script, extraEnv = {}, extraArgs = []) {
  const outPath = join(dir, "spawn-stdout.txt");
  const errPath = join(dir, "spawn-stderr.txt");
  const outFd = openSync(outPath, "w");
  const errFd = openSync(errPath, "w");
  let r;
  try {
    r = spawnSync("bash", [join(dir, "bin", script), ...extraArgs], {
      encoding: "utf8", cwd: dir, timeout: spawnBackstopMs(), stdio: ["ignore", outFd, errFd],
      env: { ...process.env, HOME: join(dir, "home"), PATH: `${join(dir, "stub")}:${process.env.PATH}`, DOCKER_LOG: join(dir, "docker.log"), NPX_LOG: join(dir, "npx.log"), GH_LOG: join(dir, "gh.log"), HERDR_PANE_ID: "", HERDR_ENV: "", ...extraEnv },
    });
  } finally {
    closeSync(outFd);
    closeSync(errFd);
  }
  r.stdout = readFileSync(outPath, "utf8");
  r.stderr = readFileSync(errPath, "utf8");
  return r;
}

export function refusalLine(r) {
  const lines = (r.stderr || "").split("\n").map((l) => l.replace(/\x1b\[[0-9;]*m/g, ""));
  const i = lines.findIndex((l) => l.startsWith("ERROR: "));
  if (i === -1) return undefined;
  let j = i + 1;
  while (j < lines.length && lines[j] !== "") j++;
  return lines.slice(i, j).join("\n");
}
export const npxLog = (dir) => (existsSync(join(dir, "npx.log")) ? readFileSync(join(dir, "npx.log"), "utf8").trim().split("\n").filter(Boolean) : []);
export const RUNNER = { "afk.sh": ["--offline --no tsx .sandcastle/main.mts"], "tui.sh": ["--yes tsx .sandcastle/tui.mts"] };
export const HASH_FILE = { "afk.sh": ".image-build-hash-afk", "tui.sh": ".image-build-hash" };
export const HASH_OK = { "afk.sh": sha256(DF_AFK + EPI) + "\n", "tui.sh": sha256(DF + EPI) + "\n" };
