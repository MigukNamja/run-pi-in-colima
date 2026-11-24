/**
 * The envcheck suite family's one import surface (#667 cleave of
 * bin/lib/test/envcheck.test.mjs): the module paths every sibling spawns, the runLib
 * harness and the .env fixture, the proxy-store fixture family, the key-gate
 * prelude and the forwards.mjs fixture. Test bodies live in the topic
 * siblings; nothing here knows a verdict.
 */

import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { copyProxyFamily } from "../../../harness/lib/proxymodules.mjs";

const LIB = resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "envcheck.sh");
const OWNER_PARSE = resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "providerkeyslib", "pkparse.sh");
const OWNER_REFUSE = resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "providerkeyslib", "refuse.sh");
const INSTALLER = resolve(import.meta.dirname, "..", "..", "..", "bin", "init-repo.sh");
const KEYGATE = resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "keygate.sh");
const AFK = resolve(import.meta.dirname, "..", "..", "..", "bin", "afk.sh");
const TPL_AFK = resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "slice", "tpl", "afk.sh.tpl");
const LAUNCHERLIB = resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "launcherlib.sh");
const LIB_VALUE = resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "envchecklib", "value.sh");
const LIB_AGREE = resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "envchecklib", "agreement.sh");
const TPL_TUI = resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "slice", "tpl", "tui.sh.tpl");
const FORWARDS_MJS = resolve(import.meta.dirname, "..", "..", "..", ".sandcastle", "forwards.mjs");
function runLib(snippet) {
  return spawnSync("bash", ["-c", `source "$LIB" || exit 9\n${snippet}`, "run"], {
    encoding: "utf8",
    env: { ...process.env, LIB },
  });
}

function withEnvFile(content, fn) {
  const dir = mkdtempSync(join(tmpdir(), "envcheck-"));
  const f = join(dir, ".env");
  if (content !== null) writeFileSync(f, content);
  try {
    return fn(f);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const HOST_MODELS = JSON.stringify({
  providers: {
    greenpt: {
      baseUrl: "https://api.greenpt.invalid/v1",
      apiKey: "${GREENPT_API_KEY}",
      models: [{ id: "glm-test" }],
    },
  },
});

const PROXY_MODELS = JSON.stringify({
  providers: {
    greenpt: {
      baseUrl: "https://api.greenpt.invalid/v1",
      apiKey: "no key required",
      models: [{ id: "glm-test" }],
    },
  },
});

function withProxyFixture(fn, { staged = PROXY_MODELS, env = "GH_TOKEN=github_pat_e2e\n", store = { "GREENPT_API_KEY": "sk-store-e2e" }, forwards = "GH_TOKEN=github_pat_e2e\n" } = {}) {
  const root = mkdtempSync(join(tmpdir(), "keygate-proxy-"));
  const home = join(root, "home");
  const repo = join(root, "repo");
  mkdirSync(join(home, ".pi", "agent"), { recursive: true });
  mkdirSync(join(repo, ".sandcastle"), { recursive: true });
  mkdirSync(join(home, ".sandcastle-secrets"), { recursive: true });
  writeFileSync(join(home, ".pi", "agent", "models.json"), HOST_MODELS);
  writeFileSync(join(repo, ".sandcastle", "models.json"), staged);
  writeFileSync(join(repo, ".sandcastle", ".env"), env);
  chmodSync(join(repo, ".sandcastle", ".env"), 0o600);
  writeFileSync(join(repo, ".sandcastle", ".gitignore"), ".env\nmodels.json\n");
  if (store !== null) {
    let pk = "";
    for (const [k, v] of Object.entries(store)) pk += `${k}=${v}\n`;
    writeFileSync(join(home, ".sandcastle-secrets", "provider-keys.env"), pk);
    chmodSync(join(home, ".sandcastle-secrets", "provider-keys.env"), 0o600);
    writeFileSync(join(home, ".sandcastle-secrets", "providers.json"), JSON.stringify({ version: 1, providers: { greenpt: { upstream: "https://api.greenpt.invalid/v1", port: 18434, apiKeyEnv: "GREENPT_API_KEY" } } }));
    if (forwards !== null) {
      writeFileSync(join(home, ".sandcastle-secrets", "forwards.env"), forwards);
      chmodSync(join(home, ".sandcastle-secrets", "forwards.env"), 0o600);
    }
  }
  copyProxyFamily(join(repo, ".sandcastle"));
  try {
    return fn({ root, home, repo, envf: join(repo, ".sandcastle", ".env"), staged: join(repo, ".sandcastle", "models.json") });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const KEYGATE_PRELUDE = [
  'info() { printf "%s\\n" "$*"; }',
  'warn() { printf "%s\\n" "WARNING: $*" >&2; }',
  'die() { printf "%s\\n" "ERROR: $*" >&2; exit 1; }',
  'have() { command -v "$1" >/dev/null 2>&1; }',
].join("\n");

function runKeyGatePhase(repo, home) {
  return spawnSync("bash", ["-c", [
    KEYGATE_PRELUDE,
    `source ${JSON.stringify(KEYGATE)} || exit 9`,
    `REPO=${JSON.stringify(repo)}`,
    "MODEL=greenpt/glm-test",
    "MODEL_EXPLICIT=1",
    "THINKING=medium",
    "phase_key_gate",
  ].join("\n"), "run"], {
    encoding: "utf8",
    env: { ...process.env, HOME: home },
  });
}

function withForwardsFixture(fn, opts = {}) {
  withProxyFixture(({ repo, home, envf }) => {
    copyFileSync(FORWARDS_MJS, join(repo, ".sandcastle", "forwards.mjs"));
    return fn({ repo, home, envf, fwd: join(home, ".sandcastle-secrets", "forwards.env") });
  }, opts);
}

export { LIB, OWNER_PARSE, OWNER_REFUSE, INSTALLER, KEYGATE, AFK, TPL_AFK, TPL_TUI, LAUNCHERLIB, LIB_VALUE, LIB_AGREE, FORWARDS_MJS, KEYGATE_PRELUDE, runKeyGatePhase, runLib, withEnvFile, withProxyFixture, withForwardsFixture, copyProxyFamily };
