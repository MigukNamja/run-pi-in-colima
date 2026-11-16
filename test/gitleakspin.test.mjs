import { test } from "node:test";
import assert from "node:assert/strict";
import { execSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyProxyFamily } from "./lib/proxymodules.mjs";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { tplSha } from "./lib/tplsha.mjs";

/**
 * Seam: #498 — the gitleaks pin-freshness probe. One module
 * (bin/lib/gitleakspin.sh) owns the canonical pin (version + both sha256
 * checksums), a TTL-gated single-flight release check over a cache file, and
 * the one-line stale-pin notice. The contract under test here: the notice
 * prints from the cache with zero network calls; the refresh is silent on
 * every failure (offline, throttled, error-body, toolless), advances the TTL
 * window on failure, makes exactly one bounded call per window with no
 * timeout(1) and no jq, never wedges a launch (backgrounded, all fds
 * redirected), never leaks into the child's env/stdin/argv, and never
 * changes the caller's exit status. Every branch of gitleakspin_fetch_tag is
 * bounded by the same fetch timeout — the gh arm's auth-status guard included
 * (#565): a wedged guard is killed near its bound and falls through to the
 * curl arm, so no network stall on either probe outlives the bound. The
 * launcher probe arms make zero calls.
 * The literal pin sites (action.yml, hook, Dockerfiles) are asserted against
 * the module's pin by test/citestjob.test.mjs; this suite only checks that
 * the canonical file exists at the pin the consumers claim.
 */

const ROOT = resolve(import.meta.dirname, "..");
const MODULE = resolve(ROOT, "bin", "lib", "gitleakspin.sh");
const AFK_SH = resolve(ROOT, "bin", "afk.sh");
const TUI_SH = resolve(ROOT, "bin", "tui.sh");
const INSTALLER = resolve(ROOT, "bin", "init-repo.sh");
const SHIPMANIFEST = resolve(ROOT, "bin", "lib", "shipmanifest.sh");

const BASH = resolveCmd("bash");

const CACHE_REL = join(".sandcastle", ".gitleaks-release-check");
const NOW = () => String(Math.floor(Date.now() / 1000));
const NOTICE_LINE = (pinned, latest) =>
  `gitleaks: pinned v${pinned}, latest ${latest} — bump bin/lib/gitleakspin.sh, then re-run bin/init-repo.sh`;

const sha256 = (s) => createHash("sha256").update(s).digest("hex");
const TUI_MTS = 'import { interactive } from "@ai-hero/sandcastle";\ninteractive({ docker: { imageName: "sandcastle:gitleakspin" } });\n';
const MAIN_MTS = 'const AFK_AGENT = pi("greenpt/glm-5.3-flash:medium");\nrun({ docker: { imageName: "sandcastle:gitleakspin-afk" } });\n';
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

function resolveCmd(name) {
  for (const d of (process.env.PATH || "").split(":")) {
    if (!d) continue;
    const p = join(d, name);
    if (existsSync(p)) return p;
  }
  return null;
}

/**
 * Runs a module at an arbitrary path (the shipped copy, not the canonical
 * one) with cwd=dir and a scrubbed tool dir.
 */
const BORING_TOOLS = ["bash", "sh", "date", "sed", "tail", "head", "cat", "mkdir", "mv", "rm", "find", "mktemp", "sleep", "touch", "uname", "dirname", "grep"];

function linkTool(binDir, t) {
  const real = resolveCmd(t);
  if (!real) return;
  try {
    symlinkSync(real, join(binDir, t));
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
  }
}

function linkBoringTools(binDir) {
  BORING_TOOLS.forEach((t) => linkTool(binDir, t));
}

function moduleHarnessStandalone(modulePath, dir) {
  const tools = join(dir, "tools-standalone");
  mkdirSync(tools, { recursive: true });
  mkdirSync(join(dir, "home"), { recursive: true });
  linkBoringTools(tools);
  return {
    run: (script) =>
      spawnSync(BASH, ["-c", `set -euo pipefail\nsource ${JSON.stringify(modulePath)}\n${script}`], {
        cwd: dir,
        encoding: "utf8",
        env: { ...process.env, PATH: tools, HOME: join(dir, "home"), GL_LOG: join(dir, "gl.log") },
      }),
  };
}

function seedCache(dir, attempt, latest) {
  const p = join(dir, CACHE_REL);
  mkdirSync(join(dir, ".sandcastle"), { recursive: true });
  let body = `attempt=${attempt}\n`;
  if (latest !== null) body += `latest=${latest}\n`;
  writeFileSync(p, body);
  return p;
}

const cacheBody = (dir) => {
  const p = join(dir, CACHE_REL);
  return existsSync(p) ? readFileSync(p, "utf8") : null;
};

const logLines = (path, needle) => {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8").split("\n").filter((l) => l.includes(needle));
};

/**
 * A scrubbed-PATH module harness: the tool dir carries symlinks to the
 * boring coreutils only — no gh, no curl, no timeout(1) — so every network
 * and bounding behavior must come from the stubs this suite writes. Runs the
 * given script with cwd=dir (the cache's default relative path resolves
 * there) under set -euo pipefail, so a non-zero from any gitleakspin call
 * fails the wrapper and shows up as a non-zero status.
 */
function moduleHarness({ stubs = [], env = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "gitleakspin-unit-"));
  mkdirSync(join(dir, "bin", "lib"), { recursive: true });
  mkdirSync(join(dir, ".sandcastle"), { recursive: true });
  mkdirSync(join(dir, "home"), { recursive: true });
  const binDir = join(dir, "tools");
  mkdirSync(binDir, { recursive: true });
  linkBoringTools(binDir);
  stubs.forEach(([name, body]) => {
    writeFileSync(join(binDir, name), body, { mode: 0o755 });
  });
  copyFileSync(MODULE, join(dir, "bin", "lib", "gitleakspin.sh"));
  const h = {
    dir,
    ghLog: join(dir, "gh.log"),
    glLog: join(dir, "gl.log"),
    env: () => ({
      ...process.env,
      PATH: binDir,
      HOME: join(dir, "home"),
      GH_LOG: join(dir, "gh.log"),
      GL_LOG: join(dir, "gl.log"),
      ...env,
    }),
    run: (script) =>
      spawnSync(BASH, ["-c", `set -euo pipefail\nsource bin/lib/gitleakspin.sh\n${script}`], {
        cwd: dir,
        encoding: "utf8",
        env: h.env(),
      }),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
  return h;
}

const CURL_STUB = [
  "#!/usr/bin/env bash",
  'printf \'%s\\n\' "$*" >> "${GL_LOG:?}"',
  'case "${GL_MODE:-answer}" in',
  "  hang) sleep 30 </dev/null >/dev/null 2>&1 ;;",
  "  fail22) exit 22 ;;",
  "  limited) printf '%s\\n' '{\"message\":\"API rate limit exceeded for 1.2.3.4.\",\"documentation_url\":\"https://docs.github.com\"}'; exit 0 ;;",
  "esac",
  'case "${GL_MODE:-answer}" in slow) sleep 0.5 ;; esac',
  "printf '%s\\n' '{\"tag_name\": \"v8.31.0\", \"name\": \"8.31.0\"}'",
].join("\n");

const GH_STUB = [
  "#!/usr/bin/env bash",
  'printf \'%s\\n\' "$*" >> "${GH_LOG:?}"',
  'case "$1 $2" in',
  '  "auth status")',
  '    case "${GH_AUTH_MODE:-answer}" in',
  "      hang) sleep 30 </dev/null >/dev/null 2>&1 ;;",
  '      *) exit "${GH_AUTH_EXIT:-0}" ;;',
  "    esac ;;",
  '  "issue list") printf \'%s\\n\' $\'186\\tstub title\' ;;',
  '  *"releases/latest"*)',
  '    case "${GH_MODE:-answer}" in',
  "      hang) sleep 30 </dev/null >/dev/null 2>&1 ;;",
  "      fail) exit 1 ;;",
  "      limited) printf '%s\\n' '{\"message\":\"API rate limit exceeded\"}' ;;",
  "      *) printf '%s\\n' 'v8.31.0' ;;",
  "    esac ;;",
  "  *) exit 0 ;;",
  "esac",
  "",
].join("\n");

test("#498 stale pin + seeded cache: the notice prints its exact one line from the cache, with zero network calls", () => {
  const h = moduleHarness({ stubs: [["curl", CURL_STUB], ["gh", GH_STUB]] });
  try {
    seedCache(h.dir, NOW(), "v8.31.0");
    const r = h.run("gitleakspin_report_sync");
    assert.equal(r.status, 0, `the report never changes the caller's exit status: ${r.stderr}`);
    assert.equal(r.stdout, `${NOTICE_LINE("8.30.1", "v8.31.0")}\n`, "the notice is exactly the one line");
    assert.deepEqual(logLines(h.glLog, "releases"), [], "a cached answer must make no network call");
    assert.deepEqual(logLines(h.ghLog, "releases"), [], "a cached answer must make no network call (gh arm)");
  } finally {
    h.cleanup();
  }
});

test("#498 fresh pin: the cache's latest equals the pinned version — silent, rc 0", () => {
  const h = moduleHarness({ stubs: [["curl", CURL_STUB], ["gh", GH_STUB]] });
  try {
    seedCache(h.dir, NOW(), "v8.30.1");
    const r = h.run("gitleakspin_notice && gitleakspin_report_sync");
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "", "a matching latest must print nothing");
  } finally {
    h.cleanup();
  }
});

test("#498 no cache at all: notice is silent; the first refresh runs and its notice is one call away", () => {
  const h = moduleHarness({ stubs: [["curl", CURL_STUB]] });
  try {
    const r = h.run("gitleakspin_notice");
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "", "no cache means no claim — silence");
    const r2 = h.run("gitleakspin_refresh && gitleakspin_notice");
    assert.equal(r2.status, 0, r2.stderr);
    assert.equal(r2.stdout, `${NOTICE_LINE("8.30.1", "v8.31.0")}\n`);
    assert.equal(logLines(h.glLog, "releases/latest").length, 1, "exactly one call for the first refresh");
  } finally {
    h.cleanup();
  }
});

test("#498 silent-on-failure: offline, HTTP-failure, throttle-body and toolless all leave rc 0, no output, and an attempt-only cache", () => {
  const modes = [
    ["offline", [], {}],
    ["curl exit 22 (curl -f on an HTTP error)", [["curl", CURL_STUB]], { GL_MODE: "fail22" }],
    ["throttle body with exit 0", [["curl", CURL_STUB]], { GL_MODE: "limited" }],
    ["gh authenticated but failing", [["gh", GH_STUB]], { GH_MODE: "fail" }],
    ["gh throttle body", [["gh", GH_STUB]], { GH_MODE: "limited" }],
  ];
  modes.forEach(([label, stubs, env]) => {
    const h = moduleHarness({ stubs, env });
    try {
      const r = h.run("gitleakspin_refresh");
      assert.equal(r.status, 0, `${label}: the refresh must be silent and rc 0: ${r.stderr}`);
      assert.equal(r.stdout, "", `${label}: silence`);
      assert.equal(r.stderr, "", `${label}: nothing on stderr either`);
      const body = cacheBody(h.dir);
      assert.ok(body && /^attempt=\d+\n$/.test(body), `${label}: the cache records attempt only, got ${JSON.stringify(body)}`);
      const notice = h.run("gitleakspin_notice");
      assert.equal(notice.stdout, "", `${label}: an attempt-only cache prints no notice`);
      assert.equal(existsSync(join(h.dir, `${CACHE_REL}.lock`)), false, `${label}: a failed refresh must not leave its lock behind`);
    } finally {
      h.cleanup();
    }
  });
});

test("#498 TTL window: one call on success, one on failure, and no call at all inside the window — GITLEAKS_PIN_TTL_SECONDS honored", () => {
  const h = moduleHarness({ stubs: [["curl", CURL_STUB]] });
  try {
    const r = h.run("gitleakspin_refresh");
    assert.equal(r.status, 0, r.stderr);
    assert.match(cacheBody(h.dir), /^attempt=\d+\nlatest=v8\.31\.0\n$/, "success records attempt + latest");
    assert.equal(logLines(h.glLog, "releases/latest").length, 1, "success: exactly one call");

    const r2 = h.run("gitleakspin_refresh");
    assert.equal(r2.status, 0, r2.stderr);
    assert.equal(logLines(h.glLog, "releases/latest").length, 1, "inside the TTL window the second refresh makes no call");

    const r3 = h.run("GITLEAKS_PIN_TTL_SECONDS=0 gitleakspin_refresh");
    assert.equal(r3.status, 0, r3.stderr);
    assert.equal(logLines(h.glLog, "releases/latest").length, 2, "TTL 0 forces a re-probe");

    const r4 = h.run("GITLEAKS_PIN_TTL_SECONDS=not-a-number gitleakspin_refresh");
    assert.equal(r4.status, 0, "a garbage TTL must not crash or kill the caller");
    assert.equal(logLines(h.glLog, "releases/latest").length, 2, "garbage TTL falls back to the 24h default — the fresh window blocks the probe");

    seedCache(h.dir, String(Math.floor(Date.now() / 1000) - 90000), "v8.30.1");
    const r5 = h.run("GITLEAKS_PIN_TTL_SECONDS=not-a-number gitleakspin_refresh");
    assert.equal(r5.status, 0, r5.stderr);
    assert.equal(logLines(h.glLog, "releases/latest").length, 3, "with the window expired, the garbage TTL probes under the 24h default");
  } finally {
    h.cleanup();
  }
});

test("#498 failure advances the window too: a failed refresh is not retried until the TTL passes", () => {
  const h = moduleHarness({ stubs: [["curl", CURL_STUB]], env: { GL_MODE: "fail22" } });
  try {
    h.run("gitleakspin_refresh");
    assert.equal(logLines(h.glLog, "releases/latest").length, 1);
    const r = h.run("gitleakspin_refresh");
    assert.equal(r.status, 0, r.stderr);
    assert.equal(logLines(h.glLog, "releases/latest").length, 1, "the failed attempt already advanced the window");
  } finally {
    h.cleanup();
  }
});

test("#498 single-flight: six concurrent refreshes against a slow stub make exactly one call, and a held lock makes losers return immediately", () => {
  const h = moduleHarness({ stubs: [["curl", CURL_STUB]], env: { GL_MODE: "slow" } });
  try {
    const r = h.run("for i in 1 2 3 4 5 6; do gitleakspin_refresh & done; wait");
    assert.equal(r.status, 0, r.stderr);
    assert.equal(logLines(h.glLog, "releases/latest").length, 1, "the mkdir lock must serialize six racers into one call");
    assert.equal(existsSync(join(h.dir, `${CACHE_REL}.lock`)), false, "the winner releases the lock");
    assert.match(cacheBody(h.dir), /latest=v8\.31\.0/);

    mkdirSync(join(h.dir, `${CACHE_REL}.lock`));
    const held = h.run("gitleakspin_refresh");
    assert.equal(held.status, 0, held.stderr);
    assert.equal(logLines(h.glLog, "releases/latest").length, 1, "a lock without a stamp while the attempt is fresh: the loser returns 0 with no call");

    writeFileSync(join(h.dir, `${CACHE_REL}.lock`, "ts"), `${Math.floor(Date.now() / 1000)}\n`);
    rmSync(join(h.dir, CACHE_REL));
    const stamped = h.run("gitleakspin_refresh");
    assert.equal(stamped.status, 0, stamped.stderr);
    assert.equal(logLines(h.glLog, "releases/latest").length, 1, "a lock with a fresh stamp is held even when the attempt is expired — find(1) semantics are not involved");
  } finally {
    h.cleanup();
  }
});

test("#498 a lock stamped over 60s ago is broken once — the refresh proceeds, and never with timeout(1) in PATH", () => {
  const h = moduleHarness({ stubs: [["curl", CURL_STUB]] });
  try {
    mkdirSync(join(h.dir, `${CACHE_REL}.lock`));
    writeFileSync(join(h.dir, `${CACHE_REL}.lock`, "ts"), `${Math.floor(Date.now() / 1000) - 7200}\n`);
    const r = h.run("gitleakspin_refresh");
    assert.equal(r.status, 0, r.stderr);
    assert.equal(logLines(h.glLog, "releases/latest").length, 1, "the stale lock is broken and the probe proceeds");
    assert.equal(existsSync(join(h.dir, `${CACHE_REL}.lock`)), false, "and the lock does not survive the refresh");
    const src = readFileSync(MODULE, "utf8");
    assert.doesNotMatch(src, /(^|[;&|!\(\s])timeout(\s|$)/, "the module must not invoke timeout(1) — its own sleep-and-kill watchdog is the bound");
    assert.doesNotMatch(src, /(^|[;&|!\(\s])jq(\s|$)/, "the module must not invoke jq — the tag is parsed with sed (gh's --jq flag is not a jq dependency)");
  } finally {
    h.cleanup();
  }
});

test("#498 a never-answering network is bounded: the refresh returns within its fetch timeout, silent, attempt-only — no timeout(1) on PATH", () => {
  const h = moduleHarness({ stubs: [["curl", CURL_STUB]], env: { GL_MODE: "hang", GITLEAKS_PIN_FETCH_TIMEOUT: "1" } });
  try {
    const t0 = Date.now();
    const r = h.run("gitleakspin_refresh");
    const wall = Date.now() - t0;
    assert.equal(r.status, 0, r.stderr);
    assert.ok(wall < 15000, `the watchdog must kill the hanging fetch near its 1s bound — took ${wall}ms`);
    assert.ok(wall >= 1000, `the bound must actually hold the fetch open for its window — took ${wall}ms`);
    assert.match(cacheBody(h.dir), /^attempt=\d+\n$/, "a killed fetch leaves attempt only");
    assert.equal(existsSync(join(h.dir, `${CACHE_REL}.lock`)), false, "and the lock is released");
  } finally {
    h.cleanup();
  }
});

test("#565 a wedged gh auth status guard is bounded: the refresh returns near its fetch timeout, attempt-only, no curl on PATH", () => {
  const h = moduleHarness({ stubs: [["gh", GH_STUB]], env: { GH_AUTH_MODE: "hang", GITLEAKS_PIN_FETCH_TIMEOUT: "1" } });
  try {
    const t0 = Date.now();
    const r = h.run("gitleakspin_refresh");
    const wall = Date.now() - t0;
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "", "silence");
    assert.equal(r.stderr, "", "nothing on stderr either");
    assert.ok(wall >= 1000, `the bound must hold the wedged guard open for its window — took ${wall}ms`);
    assert.ok(wall < 15000, `the watchdog must kill the wedged guard near its 1s bound — took ${wall}ms`);
    assert.match(cacheBody(h.dir), /^attempt=\d+\n$/, "a killed auth guard leaves attempt only");
    assert.equal(existsSync(join(h.dir, `${CACHE_REL}.lock`)), false, "and the lock is released");
    assert.deepEqual(logLines(h.ghLog, "releases/latest"), [], "the release fetch never runs while the guard is wedged");
  } finally {
    h.cleanup();
  }
});

test("#565 a wedged gh auth status guard falls through to the bounded curl arm inside its bound", () => {
  const h = moduleHarness({ stubs: [["gh", GH_STUB], ["curl", CURL_STUB]], env: { GH_AUTH_MODE: "hang", GITLEAKS_PIN_FETCH_TIMEOUT: "1" } });
  try {
    const t0 = Date.now();
    const r = h.run("gitleakspin_refresh");
    const wall = Date.now() - t0;
    assert.equal(r.status, 0, r.stderr);
    assert.ok(wall < 15000, `the fallback must stay inside the guard's 1s bound — took ${wall}ms`);
    assert.match(cacheBody(h.dir), /^attempt=\d+\nlatest=v8\.31\.0\n$/, "the curl arm answers after the wedged guard is killed");
    assert.equal(logLines(h.ghLog, "releases/latest").length, 0, "the gh release fetch never runs");
    assert.equal(logLines(h.glLog, "releases/latest").length, 1, "exactly one curl call");
  } finally {
    h.cleanup();
  }
});

test("#498 cache hygiene: the atomic write leaves no temp files, and GITLEAKS_PIN_CACHE relocates the cache", () => {
  const h = moduleHarness({ stubs: [["curl", CURL_STUB]] });
  try {
    const r = h.run("gitleakspin_refresh");
    assert.equal(r.status, 0, r.stderr);
    const leftovers = readdirSync(join(h.dir, ".sandcastle")).filter((f) => f.startsWith(".gitleaks-release-check.tmp."));
    assert.deepEqual(leftovers, [], "the $$-suffixed temp must be gone after the atomic mv");

    const before = cacheBody(h.dir);
    const alt = join(h.dir, "elsewhere", "pincheck");
    const r2 = h.run(`GITLEAKS_PIN_TTL_SECONDS=0 GITLEAKS_PIN_CACHE=${JSON.stringify(alt)} gitleakspin_refresh`);
    assert.equal(r2.status, 0, r2.stderr);
    assert.match(readFileSync(alt, "utf8"), /latest=v8\.31\.0/, "the override lands where the caller pointed");
    assert.equal(cacheBody(h.dir), before, "the default cache is untouched when overridden");
  } finally {
    h.cleanup();
  }
});

test("#498 the refresh never changes the caller's exit status, even chained under set -e in every failure mode", () => {
  const modes = [
    ["offline", [], {}],
    ["hanging fetch", [["curl", CURL_STUB]], { GL_MODE: "hang", GITLEAKS_PIN_FETCH_TIMEOUT: "1" }],
    ["throttle body", [["curl", CURL_STUB]], { GL_MODE: "limited" }],
  ];
  modes.forEach(([label, stubs, env]) => {
    const h = moduleHarness({ stubs, env });
    try {
      const r = h.run("gitleakspin_refresh && gitleakspin_notice && gitleakspin_report_sync && echo CHAINED-OK");
      assert.equal(r.status, 0, `${label}: ${r.stderr}`);
      assert.match(r.stdout, /CHAINED-OK/, `${label}: the caller's own commands must still run`);
    } finally {
      h.cleanup();
    }
  });
});

/**
 * Launcher-level harness: the same sandbox launcherexit uses (stubbed
 * docker/npx/pi, seeded .sandcastle fixtures, pi-state, secret store) plus
 * this suite's gh/curl stubs on PATH and an npx stub that can dump the child
 * environment and the bytes pushed to the child's stdin.
 */
const LAUNCHER_MODULES = ["envcheck", "gitleakspin", "herdrrelease", "imagebuild", "pimirror", "nodedeps", "tsname", "launcherlib", "afksync", "afkreport", "afklogrotate", "afkrunlog", "advisorstage", "secretgate", "seamcontract"];

function installLauncherModules(dir) {
  mkdirSync(join(dir, "bin", "lib"), { recursive: true });
  LAUNCHER_MODULES.forEach((m) => {
    copyFileSync(resolve(ROOT, "bin", "lib", `${m}.sh`), join(dir, "bin", "lib", `${m}.sh`));
  });
  for (const lib of ["envchecklib", "pimirrorlib", "afkreportlib", "imagebuildlib"]) cpSync(resolve(ROOT, "bin", "lib", lib), join(dir, "bin", "lib", lib), { recursive: true });
  copyFileSync(resolve(ROOT, "bin", "lib", "afklog.awk"), join(dir, "bin", "lib", "afklog.awk"));
  copyFileSync(resolve(ROOT, "bin", "lib", "afkmark.mjs"), join(dir, "bin", "lib", "afkmark.mjs"));
  copyFileSync(TUI_SH, join(dir, "bin", "tui.sh"));
  copyFileSync(AFK_SH, join(dir, "bin", "afk.sh"));
  chmodSync(join(dir, "bin", "tui.sh"), 0o755);
  chmodSync(join(dir, "bin", "afk.sh"), 0o755);
}

function writeLauncherStubs(dir) {
  mkdirSync(join(dir, "stub"));
  writeFileSync(join(dir, "stub", "pi"), '#!/usr/bin/env bash\nprintf "%s\\n" "9.9.9"\n', { mode: 0o755 });
  writeFileSync(
    join(dir, "stub", "docker"),
    '#!/usr/bin/env bash\nprintf "%s\\n" "$*" >> "$DOCKER_LOG"\n[[ "$1" == "run" ]] && exit 1\nexit 0\n',
    { mode: 0o755 },
  );
  writeFileSync(
    join(dir, "stub", "npx"),
    '#!/usr/bin/env bash\nprintf "%s\\n" "$*" >> "$NPX_LOG"\n[[ -n "${NPX_ENV_DUMP:-}" ]] && env > "$NPX_ENV_DUMP"\n[[ -n "${NPX_STDIN_DUMP:-}" ]] && cat > "$NPX_STDIN_DUMP"\n[[ -n "${NPX_EXIT:-}" ]] && exit "$NPX_EXIT"\nexit 0\n',
    { mode: 0o755 },
  );
  writeFileSync(join(dir, "stub", "gh"), GH_STUB, { mode: 0o755 });
  writeFileSync(join(dir, "stub", "curl"), CURL_STUB, { mode: 0o755 });
}

function writeSandboxAssets(dir) {
  mkdirSync(join(dir, ".sandcastle"), { recursive: true });
  writeFileSync(join(dir, ".sandcastle", "tui.mts"), TUI_MTS);
  writeFileSync(join(dir, ".sandcastle", "main.mts"), MAIN_MTS);
  writeFileSync(join(dir, ".sandcastle", "Dockerfile"), DF);
  writeFileSync(join(dir, ".sandcastle", "Dockerfile.afk"), DF_AFK);
  writeFileSync(join(dir, ".sandcastle", "entrypoint.sh"), EPI);
  chmodSync(join(dir, ".sandcastle", "entrypoint.sh"), 0o755);
  for (const mod of ["afklock.mjs", "afksync.mjs"]) copyFileSync(resolve(ROOT, ".sandcastle", mod), join(dir, ".sandcastle", mod));
  copyProxyFamily(join(dir, ".sandcastle"));
  writeFileSync(join(dir, ".sandcastle", "models.json"), MODELS);
  writeFileSync(join(dir, ".sandcastle", "prompt.md"), "gh issue list\n");
  writeFileSync(join(dir, ".sandcastle", ".image-build-hash"), sha256(DF + EPI) + "\n");
  writeFileSync(join(dir, ".sandcastle", ".image-build-hash-afk"), sha256(DF_AFK + EPI) + "\n");
}

function writeSecretsStore(home) {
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
  writeFileSync(join(store, "provider-keys.env"), "GREENPT_API_KEY=sk_valid_key\nKAPITSA_API_KEY=sk_valid_kapitsa_key\nTENSORX_API_KEY=sk_valid_tensorx_key\n", { mode: 0o600 });
  writeFileSync(join(store, "forwards.env"), "GH_TOKEN=ghp_valid_token\nTAILSCALE_AUTHKEY=tskey-auth-sandbox-fixture-value\n", { mode: 0o600 });
}

function seedPiState(dir, home) {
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
}

function launcherSandbox() {
  const dir = mkdtempSync(join(tmpdir(), "gitleakspin-launch-"));
  execSync("git init -q -b main && git -c user.email=t@t -c user.name=t commit --allow-empty -q -m init", { cwd: dir, stdio: "ignore" });
  installLauncherModules(dir);
  writeLauncherStubs(dir);
  writeSandboxAssets(dir);
  const home = join(dir, "home");
  mkdirSync(home, { recursive: true });
  writeSecretsStore(home);
  seedPiState(dir, home);
  return dir;
}

function launchLauncher(dir, script, { args = [], env = {}, input } = {}) {
  return spawnSync(BASH, [join(dir, "bin", script), ...args], {
    encoding: "utf8",
    cwd: dir,
    input,
    env: {
      ...process.env,
      HOME: join(dir, "home"),
      PATH: `${join(dir, "stub")}:${process.env.PATH}`,
      DOCKER_LOG: join(dir, "docker.log"),
      NPX_LOG: join(dir, "npx.log"),
      GH_LOG: join(dir, "gh.log"),
      GL_LOG: join(dir, "gl.log"),
      HERDR_PANE_ID: "",
      HERDR_ENV: "",
      ...env,
    },
  });
}

const walkFiles = (root) => {
  const out = [];
  const walk = (d) => {
    for (const f of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, f.name);
      if (f.isDirectory()) walk(p);
      else out.push(p);
    }
  };
  if (existsSync(root)) walk(root);
  return out;
};

test("#498 the launchers print the notice from the cache with zero network calls, and the notice never reaches the child", () => {
  const dir = launcherSandbox();
  try {
    seedCache(dir, NOW(), "v8.99.9");
    const t = launchLauncher(dir, "tui.sh");
    assert.equal(t.status, 0, `tui.sh: ${t.stderr}`);
    const notice = NOTICE_LINE("8.30.1", "v8.99.9");
    assert.equal((t.stdout.match(new RegExp(notice.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g")) || []).length, 1, `the notice prints exactly once on the launcher's own stdout; got:\n${t.stdout}`);
    assert.deepEqual(logLines(join(dir, "gh.log"), "releases/latest"), [], "a cached answer makes no network call");
    assert.equal(existsSync(join(dir, "gl.log")), false, "no curl arm call either");
    assert.match(cacheBody(dir), /latest=v8\.99\.9/, "the cache is untouched by a cached notice");

    const a = launchLauncher(dir, "afk.sh");
    assert.equal(a.status, 0, `afk.sh: ${a.stderr}`);
    assert.ok(a.stdout.includes(notice), `afk.sh prints the notice on its own stdout; got:\n${a.stdout}`);
    assert.deepEqual(logLines(join(dir, "gh.log"), "releases/latest"), [], "afk.sh likewise makes no network call");
    const leaked = walkFiles(join(dir, ".sandcastle", "logs")).filter((p) => readFileSync(p, "utf8").includes("gitleaks: pinned"));
    assert.deepEqual(leaked, [], "the notice must not leak through the run's tee chains into the human log");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#498 the launcher probe arms make zero calls and print no notice, even with a stale pin cached", () => {
  const dir = launcherSandbox();
  try {
    seedCache(dir, NOW(), "v8.99.9");
    const beforeProbe = cacheBody(dir);
    const t0 = Date.now();
    const p = launchLauncher(dir, "afk.sh", { args: ["--preflight"], env: { GH_MODE: "hang" } });
    assert.equal(p.status, 0, `afk.sh --preflight: ${p.stderr}`);
    assert.ok(p.stdout.includes("AFK preflight: OK"), p.stdout);
    assert.ok(Date.now() - t0 < 15000, "the probe arm must not have hung on the network");
    assert.ok(!p.stdout.includes("gitleaks:"), "no notice on the probe arm");
    assert.deepEqual(logLines(join(dir, "gh.log"), "releases/latest"), [], "the probe arm makes no release call");
    assert.equal(cacheBody(dir), beforeProbe, "no cache write on the probe arm");

    const t = launchLauncher(dir, "tui.sh", { args: ["--preflight"], env: { GH_MODE: "hang" } });
    assert.equal(t.status, 0, `tui.sh --preflight: ${t.stderr}`);
    assert.ok(t.stdout.includes("TUI preflight: OK"), t.stdout);
    assert.ok(!t.stdout.includes("gitleaks:"), "no notice on the tui probe arm");
    assert.deepEqual(logLines(join(dir, "gh.log"), "releases/latest"), [], "the tui probe arm makes no release call");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#498 a launch against a never-answering network still completes promptly — the refresh is backgrounded and bounded", async () => {
  const dir = launcherSandbox();
  try {
    const t0 = Date.now();
    const t = launchLauncher(dir, "tui.sh", { env: { GH_MODE: "hang" } });
    const wallT = Date.now() - t0;
    assert.equal(t.status, 0, `tui.sh must not block on the hung fetch: ${t.stderr}`);
    assert.ok(wallT < 5000, `tui.sh returned in ${wallT}ms — a blocking launch holds the caller past the 8s fetch timeout`);
    assert.ok(!t.stdout.includes("gitleaks:"), "no cache, no claim — silence");
    const callDeadline = Date.now() + 2000;
    while (logLines(join(dir, "gh.log"), "releases/latest").length < 1 && Date.now() < callDeadline) await new Promise((r) => setTimeout(r, 25));
    const callsT = logLines(join(dir, "gh.log"), "releases/latest").length;
    assert.equal(callsT, 1, `the backgrounded refresh fired exactly once, got ${callsT}`);

    const a = launchLauncher(dir, "afk.sh", { env: { GH_MODE: "hang" } });
    const wallA = Date.now() - t0;
    assert.equal(a.status, 0, `afk.sh must not block on the hung fetch: ${a.stderr}`);
    assert.ok(wallA < 10000, `afk.sh full run returned ${wallA}ms after tui's start — a blocking refresh would stall on the 30s hang`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#565 a wedged gh auth status guard never holds the launcher: exit unaffected, the background refresh resolves near its bound", async () => {
  const dir = launcherSandbox();
  try {
    const t0 = Date.now();
    const t = launchLauncher(dir, "tui.sh", { env: { GH_AUTH_MODE: "hang", GITLEAKS_PIN_FETCH_TIMEOUT: "2" } });
    const wallT = Date.now() - t0;
    assert.equal(t.status, 0, `tui.sh must not block on the wedged guard: ${t.stderr}`);
    assert.ok(wallT < 5000, `tui.sh returned in ${wallT}ms — a held pipe would wait out the stub's 30s hang`);
    assert.ok(!t.stdout.includes("gitleaks:"), "no cache, no claim — silence");
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline && !/latest=v8\.31\.0/.test(cacheBody(dir) || "")) await new Promise((r) => setTimeout(r, 100));
    assert.match(cacheBody(dir) || "", /latest=v8\.31\.0/, "the background refresh completes within its bound — wedged guard killed, the curl arm answers");
    assert.equal(existsSync(join(dir, `${CACHE_REL}.lock`)), false, "the lock is released after the bound kill");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#498 stream containment: the notice rides the launcher's stdout only — never the child's env, stdin, or argv", () => {
  const dir = launcherSandbox();
  try {
    seedCache(dir, NOW(), "v8.99.9");
    const stdinDump = join(dir, "stdin.dump");
    const envDump = join(dir, "env.dump");
    const t = launchLauncher(dir, "tui.sh", {
      env: { NPX_ENV_DUMP: envDump, NPX_STDIN_DUMP: stdinDump },
      input: "STDIN-MARKER\n",
    });
    assert.equal(t.status, 0, t.stderr);
    assert.ok(t.stdout.includes(NOTICE_LINE("8.30.1", "v8.99.9")), "the notice is on the launcher's stdout");
    const dump = readFileSync(envDump, "utf8");
    assert.doesNotMatch(dump, /^GITLEAKS_/m, "no gitleaks variable is exported into the child environment");
    assert.ok(!dump.includes("gitleaks: pinned"), "the notice text is in no environment value");
    const childStdin = readFileSync(stdinDump, "utf8");
    assert.ok(childStdin.includes("STDIN-MARKER"), "fixture: the stdin capture must have worked");
    assert.ok(!childStdin.includes("gitleaks:"), "the child's stdin carries no notice");
    assert.ok(!readFileSync(join(dir, "npx.log"), "utf8").includes("gitleaks:"), "the child's argv carries no notice");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function copyLibTree(tree) {
  readdirSync(resolve(ROOT, "bin", "lib"), { withFileTypes: true })
    .filter((f) => !f.isDirectory())
    .forEach((f) => copyFileSync(resolve(ROOT, "bin", "lib", f.name), join(tree, "lib", f.name)));
  for (const lib of ["envchecklib", "pimirrorlib", "afkreportlib", "imagebuildlib"]) cpSync(resolve(ROOT, "bin", "lib", lib), join(tree, "lib", lib), { recursive: true });
  ["Dockerfile.tpl", "Dockerfile.afk.tpl"].forEach((f) => {
    copyFileSync(resolve(ROOT, "bin", "lib", "tpl", f), join(tree, "lib", "tpl", f));
  });
}

function assertLauncherCallSites(name, src) {
  assert.ok(src.includes("command -v gitleakspin_notice"), `${name} guards the module's absence`);
  assert.ok(src.includes("gitleakspin_notice"), `${name} calls the notice`);
  assert.ok(src.includes("( gitleakspin_refresh ) </dev/null >/dev/null 2>&1 &"), `${name} backgrounds the refresh with all fds redirected`);
  const probeIdx = src.indexOf(name === "bin/afk.sh" ? "AFK preflight: OK" : "TUI preflight: OK");
  const noticeIdx = src.indexOf("gitleakspin_notice");
  assert.ok(probeIdx !== -1 && noticeIdx > probeIdx, `${name}: the probe arm must exit before the notice block`);
}

function assertCacheGitignored(gitignore) {
  [".gitleaks-release-check", ".gitleaks-release-check.lock", ".gitleaks-release-check.tmp.*"].forEach((line) => {
    assert.ok(gitignore.split("\n").includes(line), `the tracked .sandcastle/.gitignore ignores ${line}`);
  });
  ["bin/lib/afkslicelib/stageextras.sh", "bin/lib/interactiveslicelib/renderdocker.sh"].forEach((gen) => {
    assert.ok(readFileSync(resolve(ROOT, gen), "utf8").includes("'.gitleaks-release-check'"), `${gen} appends the cache to generated .gitignores`);
  });
}

test("#498 the provisioned repo: the module ships byte-identical, the launchers carry the call sites, the installer wires the sync, the cache paths are gitignored", () => {
  const dir = mkdtempSync(join(tmpdir(), "gitleakspin-ship-"));
  try {
    const entries = spawnSync(BASH, ["-c", "set -euo pipefail; source bin/lib/shipmanifest.sh; shipmanifest_entries"], { cwd: ROOT, encoding: "utf8" }).stdout.trim().split("\n");
    assert.ok(entries.includes("bin/lib/gitleakspin.sh"), "the manifest carries the module");

    const tree = join(dir, "tree");
    mkdirSync(join(tree, "lib", "tpl"), { recursive: true });
    copyLibTree(tree);

    const workdir = join(dir, "work");
    mkdirSync(join(workdir, "bin", "lib"), { recursive: true });
    copyFileSync(resolve(ROOT, "bin", "lib", "shipmanifest.sh"), join(workdir, "bin", "lib", "shipmanifest.sh"));
    writeFileSync(join(workdir, "bin", "lib", "gitleakspin.sh"), "GITLEAKS_VERSION=drifted\n");
    const repair = spawnSync(BASH, ["-c", `set -euo pipefail; source bin/lib/shipmanifest.sh; shipmanifest_ship ${JSON.stringify(tree)}`], { cwd: workdir, encoding: "utf8" });
    assert.equal(repair.status, 0, `ship failed: ${repair.stderr}`);
    assert.equal(
      readFileSync(join(workdir, "bin", "lib", "gitleakspin.sh"), "utf8"),
      readFileSync(MODULE, "utf8"),
      "the shipped module restores the canonical bytes",
    );

    const shipped = moduleHarnessStandalone(join(tree, "lib", "gitleakspin.sh"), join(dir, "cache-root"));
    mkdirSync(join(dir, "cache-root", ".sandcastle"), { recursive: true });
    writeFileSync(join(dir, "cache-root", CACHE_REL), `attempt=${NOW()}\nlatest=v8.99.9\n`);
    const r = shipped.run("gitleakspin_report_sync");
    assert.equal(r.status, 0, `the shipped module must run the sync end-to-end: ${r.stderr}`);
    assert.equal(r.stdout, `${NOTICE_LINE("8.30.1", "v8.99.9")}\n`, "the shipped module's notice is the canonical line");

    const afkSrc = readFileSync(AFK_SH, "utf8");
    const tuiSrc = readFileSync(TUI_SH, "utf8");
    [["bin/afk.sh", afkSrc], ["bin/tui.sh", tuiSrc]].forEach(([name, src]) => assertLauncherCallSites(name, src));

    const instSrc = readFileSync(INSTALLER, "utf8");
    assert.ok(instSrc.includes('source "$SCRIPT_DIR/lib/gitleakspin.sh"'), "the installer sources the module");
    const reportIdx = instSrc.indexOf("gitleakspin_report_sync || true");
    const dockerIdx = instSrc.indexOf("docker daemon unreachable");
    assert.ok(reportIdx !== -1 && dockerIdx !== -1 && reportIdx > dockerIdx, "the installer runs the sync after the docker guards");

    const gitignore = readFileSync(resolve(ROOT, ".sandcastle", ".gitignore"), "utf8");
    assertCacheGitignored(gitignore);

    const mapSrc = readFileSync(resolve(ROOT, "test", "libcoveragemap.test.mjs"), "utf8");
    assert.match(mapSrc, /owner: "gitleakspin"/, "the coverage map owns the module");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
