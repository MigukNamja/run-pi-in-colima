import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { sessionsDir } from "./herdr/herdr-working.mjs";
import { startHerdrBroker } from "./herdr-broker/herdr-broker.mjs";

const BROKER_LOG = join(dirname(fileURLToPath(import.meta.url)), "logs", "herdr-broker.log");
let brokerLogDirReady = false;
export const brokerLog = (line: string) => {
  try {
    if (!brokerLogDirReady) {
      mkdirSync(dirname(BROKER_LOG), { recursive: true });
      brokerLogDirReady = true;
    }
    appendFileSync(BROKER_LOG, `${new Date().toISOString()} ${line}\n`);
  } catch {
  }
};

export async function startHerdrBrokerChannel(opts: {
  active: boolean;
  attachTarget: string;
  paneId: string;
  passthroughEnv: Record<string, string>;
  onUpstreamFailure: () => void;
}) {
  const { active: herdrActive, attachTarget, paneId: HERDR_PANE_ID, passthroughEnv, onUpstreamFailure } = opts;
  const herdrBroker = herdrActive && !attachTarget
    ? await startHerdrBroker({
        socketPath: process.env.HERDR_SOCKET_PATH || "",
        paneId: HERDR_PANE_ID,
        dialHost: "192.168.5.2",
        sessionsDir: sessionsDir(),
        containerIdPath: join(dirname(fileURLToPath(import.meta.url)), "sandbox-id"),
        term: process.env.TERM,
        colorterm: process.env.COLORTERM,
        onUpstreamFailure,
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
  return { broker: herdrBroker };
}
