/**
 * Fixture repo + spawn harness for the afkdoctor family: the stubbed
 * tool-path/launchctl/crontab/docker/probe environment (makeAfkDoctorRepo over the
 * PROBE_STUBS bodies), runDoctor and theLine. The scheduler-state fixtures
 * (plist/pin/cache/zshrc/log) live in afkdoctor-state.mjs.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { copyProxyFamily } from "../../harness/lib/proxymodules.mjs";
import { writeStampValues } from "../../harness/lib/stampvalues.mjs";
import { cpTree } from "../../harness/lib/cptree.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..");
const DOCTOR_SRC = join(ROOT, "bin", "afk-doctor.sh");
const AFK_SH = join(ROOT, "bin", "afk.sh");
const TUI_SH = join(ROOT, "bin", "tui.sh");
const PROXY_MODELS = JSON.stringify({
  providers: {
    greenpt: { baseUrl: "https://api.greenpt.invalid/v1", apiKey: "no key required", models: [{ id: "glm-test" }] },
  },
});

const TOOLS = ["bash", "sh", "env", "date", "stat", "awk", "sed", "grep", "mktemp", "rm", "mv", "cp", "cat", "sleep", "mkdir", "chmod", "head", "tr", "sort", "node", "uname", "id", "dirname"];

function linkTool(binDir, t) {
  for (const base of ["/opt/homebrew/bin", "/opt/homebrew/opt/node/bin", "/usr/local/bin", "/usr/bin", "/bin"]) {
    const p = join(base, t);
    if (existsSync(p)) {
      symlinkSync(p, join(binDir, t));
      return;
    }
  }
  if (t === "node") symlinkSync(process.execPath, join(binDir, "node"));
}

function stubScript(dir, name, body) {
  const p = join(dir, "stub", name);
  writeFileSync(p, `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(p, 0o755);
}

const LAUNCHCTL_STUB = 'if [[ -n "${LAUNCHCTL_LIST_FILE:-}" && -f "$LAUNCHCTL_LIST_FILE" ]]; then cat "$LAUNCHCTL_LIST_FILE"; fi\nexit 0';
const CRONTAB_STUB = 'if [[ "${1:-}" == "-l" && -n "${CRONTAB_FILE:-}" && -f "$CRONTAB_FILE" ]]; then cat "$CRONTAB_FILE"; fi\nexit 0';
const DOCKER_STUB = 'printf \'%s\\n\' "$*" >> "${DOCKER_LOG:-/dev/null}"\ncase "${1:-}" in info|version) exit 0 ;; run) exit 1 ;; esac\nexit 0';

const PROBE_PRELUDE = '[[ -n "${PROBE_LOG:-}" ]] && printf \'x\\n\' >> "$PROBE_LOG"\n';

const PROBE_STUBS = {
  ok: `${PROBE_PRELUDE}exit 0`,
  die: `${PROBE_PRELUDE}printf '%s\\n' "some early noise" >&2\nprintf '%s\\n' "ERROR: alpha refused because X" >&2\nprintf '%s\\n' "second line ZEDMARKER" >&2\nprintf '%s\\n' "third" >&2\nexit 1`,
  msg: `${PROBE_PRELUDE}printf '%s\\n' "$PROBE_MSG" >&2\nexit 1`,
  slow: `${PROBE_PRELUDE}exec sleep 30 </dev/null >/dev/null 2>&1`,
  signal: `${PROBE_PRELUDE}kill -TERM $$`,
};

export function makeAfkDoctorRepo({ probe = "ok", real = false, mechanisms = ["launchctl", "crontab"] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "afkdoctor-"));
  const fbin = join(dir, "fbin");
  mkdirSync(fbin);
  for (const t of TOOLS) linkTool(fbin, t);
  mkdirSync(join(dir, "stub"));
  mkdirSync(join(dir, "bin"));
  mkdirSync(join(dir, ".sandcastle"));
  mkdirSync(join(dir, "home"));
  if (mechanisms.includes("launchctl")) stubScript(dir, "launchctl", LAUNCHCTL_STUB);
  if (mechanisms.includes("crontab")) stubScript(dir, "crontab", CRONTAB_STUB);
  stubScript(dir, "docker", DOCKER_STUB);
  stubScript(dir, "tailscale", "printf '%s\\n' '{\"BackendState\": \"Running\"}'");
  copyFileSync(DOCTOR_SRC, join(dir, "bin", "afk-doctor.sh"));
  chmodSync(join(dir, "bin", "afk-doctor.sh"), 0o755);
  mkdirSync(join(dir, "bin", "lib", "afkdoctorlib"), { recursive: true });
  for (const part of ["common", "pin", "launchd", "cron", "age", "resolve", "probe", "autolock", "check", "hook", "wire"]) {
    copyFileSync(join(ROOT, "bin", "lib", "afkdoctorlib", `${part}.sh`), join(dir, "bin", "lib", "afkdoctorlib", `${part}.sh`));
  }
  copyFileSync(join(ROOT, "bin", "lib", "boundedrun.sh"), join(dir, "bin", "lib", "boundedrun.sh"));
  if (real) {
    mkdirSync(join(dir, "bin", "lib", "image"), { recursive: true });
    for (const m of ["envcheck", "herdrrelease", "repowisepin", "image/imagebuild", "image/pimirror", "nodedeps", "tsname", "launcherlib", "afksync", "verdicts"]) {
      copyFileSync(join(ROOT, "bin", "lib", `${m}.sh`), join(dir, "bin", "lib", `${m}.sh`));
    }
    for (const lib of ["envchecklib", "image/pimirrorlib", "image/imagebuildlib"]) cpTree(join(ROOT, "bin", "lib", lib), join(dir, "bin", "lib", lib), { recursive: true });
    writeStampValues(join(dir, "bin", "lib", "image", "pimirrorlib"));
    copyFileSync(AFK_SH, join(dir, "bin", "afk.sh"));
    copyFileSync(TUI_SH, join(dir, "bin", "tui.sh"));
    chmodSync(join(dir, "bin", "afk.sh"), 0o755);
    chmodSync(join(dir, "bin", "tui.sh"), 0o755);
    copyProxyFamily(join(dir, ".sandcastle"));
    writeFileSync(join(dir, ".sandcastle", "models.json"), PROXY_MODELS);
    writeFileSync(join(dir, ".sandcastle", ".env"), "GH_TOKEN=\n");
    chmodSync(join(dir, ".sandcastle", ".env"), 0o600);
    const store = join(dir, "home", ".sandcastle-secrets");
    mkdirSync(store, { recursive: true });
    writeFileSync(join(store, "providers.json"), JSON.stringify({ version: 1, providers: { greenpt: { upstream: "https://api.greenpt.invalid/v1", port: 18434, apiKeyEnv: "GREENPT_API_KEY" } } }));
    writeFileSync(join(store, "provider-keys.env"), "GREENPT_API_KEY=sk-store-fixture\n");
    chmodSync(join(store, "provider-keys.env"), 0o600);
    writeFileSync(join(store, "forwards.env"), "GH_TOKEN=github_pat_fixture\n");
    chmodSync(join(store, "forwards.env"), 0o600);
  } else {
    const probeBody = PROBE_STUBS[probe] ?? PROBE_STUBS.ok;
    writeFileSync(join(dir, "bin", "afk.sh"), `#!/usr/bin/env bash\n${probeBody}\n`);
    chmodSync(join(dir, "bin", "afk.sh"), 0o755);
  }
  return dir;
}

export function runDoctor(dir, args, extra = {}) {
  return spawnSync("bash", [join(dir, "bin", "afk-doctor.sh"), ...args], {
    encoding: "utf8",
    cwd: dir,
    input: extra.input ?? "",
    timeout: extra.timeout ?? 30000,
    env: {
      HOME: join(dir, "home"),
      PATH: `${join(dir, "stub")}:${join(dir, "fbin")}`,
      LAUNCHCTL_LIST_FILE: join(dir, "launchctl-list.txt"),
      CRONTAB_FILE: join(dir, "crontab.txt"),
      ...extra.env,
    },
  });
}

export function theLine(r, label) {
  const lines = r.stdout.split("\n").filter((l) => l.trim() !== "");
  assert.equal(lines.length, 1, `${label}: check prints exactly one stdout line, got ${JSON.stringify(r.stdout)} (stderr: ${r.stderr})`);
  return lines[0];
}
