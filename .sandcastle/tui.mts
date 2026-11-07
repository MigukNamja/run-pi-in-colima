import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { interactive, pi, type AgentProvider } from "@ai-hero/sandcastle";
import { docker } from "@ai-hero/sandcastle/sandboxes/docker";
import { isSessionWorking, sessionsDir } from "./herdr-working.mjs";
import { startHerdrBroker } from "./herdr-broker.mjs";
import { startHerdrLadder } from "./herdr-ladder.mjs";
import { DEFAULT_STORE_DIR, startProxyLifecycle } from "./proxylifecycle.mjs";
import { loadForwards, planEnv } from "./forwards.mjs";
import { startVmGuard } from "./vmguard.mjs";

const MODEL_REF = "greenpt/glm-5.3-flash";
const THINKING = "medium";



const TMUX_WRAP_SH = [
  "# pi inside the sandbox's shared pi-work tmux session (#234);",
  "# socket/session names are the image-baked pi-work wrapper's (#220/#223).",
  'if [ -n "${TMUX:-}" ]; then exec "$@"; fi',
  "trap '' HUP",
  'if tmux -L pi-work has-session -t pi-work 2>/dev/null; then',
  '  # session alive: attach ONLY — the running TUI wins (pi-work\'s convention);',
  '  # re-running the payload here would fork a second pi inside the session.',
  '  tmux -L pi-work -u attach -t pi-work || true',
  "else",
  "  # fresh create: shell-quote the payload (tmux joins new-session's",
  "  # trailing args into ONE sh -c string, destroying argv boundaries) and",
  "  # attach from t0 — output visible from birth; a crash before the first",
  "  # frame still shows. tmux 3.2–3.4 extended-keys form (pi docs tmux.md)",
  "  # lives in the entrypoint-written ~/.tmux.conf, not here. -u forces",
  "  # CLIENT_UTF8 on the client (#244): the utf8 terminal-features line only",
  "  # reaches servers started with the new config — -u also covers --attach",
  "  # onto a pre-existing server whose .tmux.conf predates it.",
  "  # sed must RECEIVE a doubled backslash: sh's double quotes strip one layer",
  "  # (dash \"\\\\\" -> \\\"), so the replacement emits the escape, not a bare quote.",
  "  q() { R=$(printf '%s' \"$1\" | sed \"" + String.raw`s/'/'\\\\''/g` + "\"); printf \"'%s'\" \"$R\"; }",
  '  CMD=""',
  '  for a in "$@"; do',
  '    CMD="$CMD $(q "$a")"',
  "  done",
  '  tmux -L pi-work -u new-session -A -s pi-work "${CMD# }" || exit 111',
  "fi",
  'HOLD="${TMUX_HOLD_SECS:-0}"',
  "END=0",
  'if [ "$HOLD" -gt 0 ] 2>/dev/null; then',
  "  END=$(( $(date +%s) + HOLD ))",
  "fi",
  "while tmux -L pi-work has-session -t pi-work 2>/dev/null; do",
  '  if [ "$END" -ne 0 ] && [ "$(date +%s)" -ge "$END" ]; then',
  '    echo "pi-tmux: TMUX_HOLD_SECS=$HOLD expired with the session alive — tearing down (set TMUX_HOLD_SECS=0 for unlimited)" >&2',
  "    break",
  "  fi",
  "  sleep 2",
  "done",
].join("\n");

const base = pi(MODEL_REF);

const agent: AgentProvider = {
  ...base,
  buildInteractiveArgs: ({ prompt }: { prompt: string }) => {
    const args = ["pi", "--model", MODEL_REF, "--thinking", THINKING];
    for (const flag of ["-c", "--continue", "-r", "--resume"]) {
      if (process.argv.slice(2).includes(flag)) args.push(flag);
    }
    if (prompt) args.push(prompt);
    return ["sh", "-c", TMUX_WRAP_SH, "pi-tmux", ...args];
  },
};

const SKILLS_DIR = `${homedir()}/.agents/skills`;
const skillsMounts = existsSync(SKILLS_DIR)
  ? [{ hostPath: SKILLS_DIR, sandboxPath: "/home/agent/.agents/skills", readonly: true }]
  : [];

const AGENTS_DIR = `${homedir()}/.pi/agent/agents`;
const agentsMounts = existsSync(AGENTS_DIR)
  ? [{ hostPath: AGENTS_DIR, sandboxPath: "/home/agent/.pi/agent/agents", readonly: true }]
  : [];
if (!existsSync(AGENTS_DIR)) {
  console.error("WARNING: no agent registry at ~/.pi/agent/agents — the subagent tool has nothing to dispatch, so skills that name agents (research, bug-hunter, code-review) degrade to the driving session. Remedy: author pi-shaped agent definitions there (Markdown + name/description/tools/model frontmatter) and relaunch bin/tui.sh (ADR-0009).");
}

if (!existsSync(".sandcastle/models.json")) {
  console.error("ERROR: .sandcastle/models.json missing — run bin/init-repo.sh to provision (it copies your host provider config into the repo).");
  process.exit(1);
}
const configMounts = [
  { hostPath: ".sandcastle/models.json", sandboxPath: "/home/agent/.sandcastle-config/models.json", readonly: true },
  ...(existsSync(".sandcastle/advisor.json")
    ? [{ hostPath: ".sandcastle/advisor.json", sandboxPath: "/home/agent/.sandcastle-config/advisor.json", readonly: true }]
    : []),
];

const passthroughEnv: Record<string, string> = {
  PI_CODING_AGENT_SESSION_DIR: "/home/agent/workspace/.sandcastle/pi-sessions",
  PI_CLIPBOARD_OSC52: "1",
};
if (process.env.TERM) passthroughEnv.TERM = process.env.TERM;
if (process.env.COLORTERM) passthroughEnv.COLORTERM = process.env.COLORTERM;
if (process.env.TMUX_HOLD_SECS) passthroughEnv.TMUX_HOLD_SECS = process.env.TMUX_HOLD_SECS;
if (process.env.TUI_NAME) passthroughEnv.TUI_NAME = process.env.TUI_NAME;

const initialPrompt = process.argv
  .slice(2)
  .filter((a) => !["-c", "--continue", "-r", "--resume"].includes(a))
  .join(" ");

const piSyncHooks = {
  sandbox: {
    onSandboxReady: [
      {
        command:
          "if [ -d /home/agent/workspace/.sandcastle/.pi/extensions ]; then " +
          "mkdir -p /home/agent/.pi/agent && " +
          "rm -rf /home/agent/.pi/agent/extensions && " +
          "cp -a /home/agent/workspace/.sandcastle/.pi/extensions /home/agent/.pi/agent/extensions; fi; " +
          "for f in /home/agent/workspace/.sandcastle/.pi/agent/*.md; do " +
          '[ -f "$f" ] && cp -f "$f" /home/agent/.pi/agent/ 2>/dev/null; done; ' +
          "if [ -f /home/agent/workspace/.sandcastle/.pi/agent/settings.json ]; then " +
          "mkdir -p /home/agent/.pi/agent && " +
          "cp -f /home/agent/workspace/.sandcastle/.pi/agent/settings.json /home/agent/.pi/agent/settings.json || " +
          'echo "WARNING: settings.json stage copy failed; container pi runs with default settings" >&2; fi; ' +
          "grep -qF 'alias tmx=' /home/agent/.bashrc 2>/dev/null || " +
          "echo \"alias tmx='tmux -L pi-work -u attach -t pi-work'\" >> /home/agent/.bashrc; " +
          "hostname > /home/agent/workspace/.sandcastle/sandbox-id 2>/dev/null; " +
          "true",
        timeoutMs: 30_000,
      },
    ],
  },
};

delete process.env.GREENPT_API_KEY;
delete process.env.KAPITSA_API_KEY;
delete process.env.TENSORX_API_KEY;
delete process.env.GH_TOKEN;
delete process.env.TAILSCALE_AUTHKEY;

const HERDR_CLI_TIMEOUT_MS = 1500;
const HERDR_PANE_ID = process.env.HERDR_PANE_ID || "";
const herdrActive =
  process.env.HERDR_ENV === "1" && !!HERDR_PANE_ID && spawnSync("herdr", ["--version"], { encoding: "utf8", timeout: HERDR_CLI_TIMEOUT_MS }).status === 0;

const TMUX_SOCKET_ARGS = ["tmux", "-L", "pi-work"];
let attachTarget = "";
if (process.stdin.isTTY && process.env.TUI_ATTACH === "1") {
  try {
    const id = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "sandbox-id"), "utf8").trim();
    if (id) {
      const running = spawnSync("docker", ["inspect", "-f", "{{.State.Running}}", id], { encoding: "utf8" });
      if (running.status === 0 && running.stdout.trim() === "true") {
        const live = spawnSync("docker", ["exec", id, ...TMUX_SOCKET_ARGS, "has-session", "-t", "pi-work"], { encoding: "utf8" });
        if (live.status === 0) attachTarget = id;
      }
    }
  } catch {
  }
}
if (process.env.TUI_ATTACH === "1" && !attachTarget) {
  console.error("==> --attach: nothing live to attach to (no live session, or stdin is not a TTY) — starting a fresh session.");
}
delete process.env.TUI_ATTACH;

const BROKER_LOG = join(dirname(fileURLToPath(import.meta.url)), "logs", "herdr-broker.log");
let brokerLogDirReady = false;
const brokerLog = (line: string) => {
  try {
    if (!brokerLogDirReady) {
      mkdirSync(dirname(BROKER_LOG), { recursive: true });
      brokerLogDirReady = true;
    }
    appendFileSync(BROKER_LOG, `${new Date().toISOString()} ${line}\n`);
  } catch {
  }
};
let herdrLadder;
const herdrBroker = herdrActive && !attachTarget
  ? await startHerdrBroker({
      socketPath: process.env.HERDR_SOCKET_PATH || "",
      paneId: HERDR_PANE_ID,
      dialHost: "192.168.5.2",
      sessionsDir: sessionsDir(),
      containerIdPath: join(dirname(fileURLToPath(import.meta.url)), "sandbox-id"),
      term: process.env.TERM,
      colorterm: process.env.COLORTERM,
      onUpstreamFailure: () => herdrLadder?.engageFallback(),
      log: brokerLog,
    })
  : undefined;
if (herdrBroker) {
  passthroughEnv.HERDR_ENV = "1";
  passthroughEnv.HERDR_PANE_ID = HERDR_PANE_ID;
  passthroughEnv.HERDR_BROKER_ADDR = herdrBroker.addr;
  passthroughEnv.HERDR_BROKER_TOKEN = herdrBroker.token;
  passthroughEnv.HERDR_CHANNEL_MARKER = "/home/agent/workspace/.sandcastle/channel-state";
  if (process.env.HERDR_FORK_DEBUG) {
    passthroughEnv.HERDR_FORK_DEBUG = "/home/agent/workspace/.sandcastle/logs/herdr-fork.log";
  }
}

const herdrRun = (args: string[]): string => {
  const r = spawnSync("herdr", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: HERDR_CLI_TIMEOUT_MS });
  if (r.error) throw r.error;
  return r.status === 0 ? r.stdout || "" : "";
};
if (herdrActive) {
  process.title = "pi";
  herdrLadder = startHerdrLadder({
    broker: herdrBroker,
    paneId: HERDR_PANE_ID,
    socketPath: process.env.HERDR_SOCKET_PATH || "",
    markerPath: join(dirname(fileURLToPath(import.meta.url)), "channel-state"),
    working: () => isSessionWorking(),
    run: herdrRun,
    log: brokerLog,
  });
}

if (attachTarget) {
  console.error(
    `==> Attaching to the live pi session in sandbox ${attachTarget} — detach with Ctrl-b d. (Resume flags/initial prompt ignored; the running TUI wins.)`,
  );
  const code = await new Promise<number>((resolve) => {
    const p = spawn(
      "docker",
      [
        "exec",
        "-it",
        "-e",
        `TERM=${process.env.TERM || "xterm-256color"}`,
        "-w",
        "/home/agent/workspace",
        attachTarget,
        ...TMUX_SOCKET_ARGS,
        "attach",
        "-t",
        "pi-work",
      ],
      { stdio: "inherit" },
    );
    p.on("close", (c) => resolve(c ?? 1));
  });
  herdrLadder?.stop();
  process.exit(code);
}

const TS_STATUS_FILE = join(dirname(fileURLToPath(import.meta.url)), "logs", "tailscale-status");
const TS_WARN_DEADLINE = Date.now() + 120_000;
const tsWarn = (line: string) => {
  console.error(`WARNING: Tailscale is DEGRADED in this sandbox — tailnet access is absent (${line}).`);
  console.error("  The sandbox itself works; only tailnet peers are unreachable (no 100.x interface).");
  console.error("  Recovery: add a fresh REUSABLE, EPHEMERAL tag:sandbox-agent-tag key as TAILSCALE_AUTHKEY=<key> to");
  console.error("  the store's forwards.env (~/.sandcastle-secrets/forwards.env, 0600 — the ADR-0020 store), then");
  console.error("  relaunch bin/tui.sh.");
  console.error("  If the status line shows an auth/key error, the key may be expired, single-use (already consumed), or wrong-tagged.");
};
let tsPoller: ReturnType<typeof setTimeout> | undefined;
let tsStatusSeen = false;
const tsPoll = () => {
  tsPoller = undefined;
  let raw = "";
  try { raw = readFileSync(TS_STATUS_FILE, "utf8").trim(); tsStatusSeen = true; } catch { raw = ""; }
  if (raw === "ok") return;
  if (raw.startsWith("degraded")) { tsWarn(raw); return; }
  if (Date.now() < TS_WARN_DEADLINE) { tsPoller = setTimeout(tsPoll, 1000); return; }
  if (!tsStatusSeen) {
    tsWarn("no status line ever appeared — the entrypoint wrote no status: TAILSCALE_AUTHKEY did not reach the container (absent from the store's forwards.env, or the image lacks tailscaled)");
  }
};
try { rmSync(TS_STATUS_FILE, { force: true }); } catch {  }
tsPoll();

const FORWARDS = await loadForwards();
if (!Object.keys(FORWARDS).length) {
  console.error("ERROR: no forwards in the credential-proxy store (" + join(process.env.RPI_PROXY_STORE_DIR ?? DEFAULT_STORE_DIR, "forwards.env") + ") — the store is the one credential source (ADR-0020); run bin/bootstrap-store.sh (fresh host) or bin/migrate-proxy-stage1.sh (an old .sandcastle/.env), then relaunch bin/tui.sh.");
  process.exit(1);
}
const proxyPlan = planEnv({ declared: Object.keys(FORWARDS), forwards: FORWARDS });
const proxyLifecycle = await startProxyLifecycle();
const VMGUARD_LOG = join(dirname(fileURLToPath(import.meta.url)), "logs", "vmguard.log");
let vmGuard: ReturnType<typeof startVmGuard> | undefined;
const ambientSnapshot: Record<string, string | undefined> = { ...process.env };
try {
  vmGuard = startVmGuard({
    network: proxyLifecycle.network,
    logPath: VMGUARD_LOG,
    warn: (line: string) => console.error(`WARNING: ${line}`),
  });
  for (const name of proxyPlan.toDelete) delete process.env[name];
  await interactive({
    name: "pi-tui",
    agent,
    branchStrategy: { type: "head" },
    sandbox: docker({ imageName: "sandcastle:run-pi-in-colima", mounts: [...configMounts, ...skillsMounts, ...agentsMounts], network: proxyLifecycle.network }),
    hooks: piSyncHooks,
    env: { ...passthroughEnv, ...proxyPlan.forwarded },
    ...(initialPrompt ? { prompt: initialPrompt } : {}),
  });
} finally {
  vmGuard?.stop();
  await proxyLifecycle.teardown();
  for (const name of proxyPlan.toDelete) {
    if (ambientSnapshot[name] !== undefined) process.env[name] = ambientSnapshot[name];
  }
  herdrLadder?.stop();
  herdrBroker?.stop();
  if (tsPoller) clearTimeout(tsPoller);
  try {
    const raw = readFileSync(TS_STATUS_FILE, "utf8").trim();
    if (raw.startsWith("degraded")) tsWarn(raw);
  } catch {  }
}
