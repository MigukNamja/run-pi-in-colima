import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { pi, type AgentProvider } from "@ai-hero/sandcastle";

export function buildAgent(modelRef: string, thinking: string, wrapSh: string): AgentProvider {
  const base = pi(modelRef);

  const agent: AgentProvider = {
    ...base,
    buildInteractiveArgs: ({ prompt }: { prompt: string }) => {
      const args = ["pi", "--model", modelRef, "--thinking", thinking];
      for (const flag of ["-c", "--continue", "-r", "--resume"]) {
        if (process.argv.slice(2).includes(flag)) args.push(flag);
      }
      if (prompt) args.push(prompt);
      return ["sh", "-c", wrapSh, "pi-tmux", ...args];
    },
  };
  return agent;
}

export function buildPassthroughEnv(): Record<string, string> {
  const passthroughEnv: Record<string, string> = {
    PI_CODING_AGENT_SESSION_DIR: "/home/agent/workspace/.sandcastle/pi-sessions",
    PI_CLIPBOARD_OSC52: "1",
  };
  if (process.env.TERM) passthroughEnv.TERM = process.env.TERM;
  if (process.env.COLORTERM) passthroughEnv.COLORTERM = process.env.COLORTERM;
  if (process.env.TMUX_HOLD_SECS) passthroughEnv.TMUX_HOLD_SECS = process.env.TMUX_HOLD_SECS;
  if (process.env.TUI_NAME) passthroughEnv.TUI_NAME = process.env.TUI_NAME;
  return passthroughEnv;
}

export function piSyncHooks() {
  return {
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
}
