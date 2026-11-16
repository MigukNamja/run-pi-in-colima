import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildAgent, buildPassthroughEnv, piSyncHooks } from "./tui-setup.mts";
import { attachAndExit } from "./tui-attachgate.mts";
import { brokerLog, startHerdrBrokerChannel } from "./tui-herdr.mts";
import { isSessionWorking } from "./herdr-working.mjs";
import { startHerdrLadder } from "./herdr-ladder.mjs";
import { tsTeardown } from "./tui-tailscale.mts";
import { runSession } from "./tui-launch.mts";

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

const agent = buildAgent(MODEL_REF, THINKING, TMUX_WRAP_SH);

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

const passthroughEnv = buildPassthroughEnv();
const initialPrompt = process.argv.slice(2).filter((a) => !["-c", "--continue", "-r", "--resume"].includes(a)).join(" ");

delete process.env.GREENPT_API_KEY;
delete process.env.KAPITSA_API_KEY;
delete process.env.TENSORX_API_KEY;
delete process.env.GH_TOKEN;
delete process.env.TAILSCALE_AUTHKEY;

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

const HERDR_CLI_TIMEOUT_MS = 1500;
const HERDR_PANE_ID = process.env.HERDR_PANE_ID || "";
const herdrActive =
  process.env.HERDR_ENV === "1" && !!HERDR_PANE_ID && spawnSync("herdr", ["--version"], { encoding: "utf8", timeout: HERDR_CLI_TIMEOUT_MS }).status === 0;

const herdrRun = (args: string[]): string => {
  const r = spawnSync("herdr", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: HERDR_CLI_TIMEOUT_MS });
  if (r.error) throw r.error;
  return r.status === 0 ? r.stdout || "" : "";
};

let herdrLadder;
const { broker: herdrBroker } = await startHerdrBrokerChannel({ active: herdrActive, attachTarget, paneId: HERDR_PANE_ID, passthroughEnv, onUpstreamFailure: () => herdrLadder?.engageFallback() });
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

if (attachTarget) await attachAndExit(attachTarget, herdrLadder, TMUX_SOCKET_ARGS);

try {
  await runSession({
    agent,
    imageName: "sandcastle:run-pi-in-colima",
    mounts: [...configMounts, ...skillsMounts, ...agentsMounts],
    passthroughEnv,
    hooks: piSyncHooks(),
    initialPrompt,
  });
} finally {
  herdrLadder?.stop();
  herdrBroker?.stop();
  tsTeardown();
}
