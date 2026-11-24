import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { sep } from "node:path";
import { hostTokenFile } from "../host-gate.mjs";
import { startCredProxy } from "../../../orchestrator/src/proxy.mjs";
import { buildStepRunArgs, stepContainerName } from "./runner-args.mjs";
import { attachRpcChat, watchSteerLog } from "./runner-chat.mjs";
import { realPathOrParent } from "./runner-mountguard.mjs";

export const GATEWAY_ALIAS = "llmproxy";
export const GATEWAY_LISTEN_PORT = 4410;
const PI_SESSIONS = `${sep}.sandcastle${sep}pi-sessions`;

function refuseTakeOver(sessionDir) {
  if (`${realPathOrParent(sessionDir)}${sep}`.includes(`${PI_SESSIONS}${sep}`)) {
    throw new Error("a step session dir never lives under .sandcastle/pi-sessions: host take-over resume is disabled for step agents");
  }
}

export async function startStepRunner(o, deps = {}) {
  refuseTakeOver(o.sessionDir);
  mkdirSync(o.sessionDir, { recursive: true });
  const proxy = await (deps.startProxy ?? startCredProxy)({ internalNetwork: true, gateway: { port: o.gateway.port }, noSignalHandlers: true, storeDir: o.storeDir });
  try {
    const token = o.gateway.issue({ runId: o.runId, issue: o.issue });
    const env = { VITO_AGENT_GATEWAY_URL: `http://${GATEWAY_ALIAS}:${GATEWAY_LISTEN_PORT}`, VITO_AGENT_GATEWAY_TOKEN: token };
    const args = buildStepRunArgs({ ...o, network: proxy.network, env, hostOnlyPaths: o.hostOnlyPaths ?? [hostTokenFile(o.repoRoot)] });
    const child = (deps.spawnImpl ?? spawn)("docker", args, { stdio: ["pipe", "pipe", "inherit"] });
    const docker = deps.runDocker ?? ((a) => spawn("docker", a, { stdio: "ignore" }));
    let tornDown = false;
    const teardown = async () => {
      if (tornDown) return;
      tornDown = true;
      o.gateway.revoke(o.runId);
      docker(["rm", "-f", stepContainerName(o.runId)]);
      await proxy.teardown();
    };
    child.on?.("exit", () => void teardown());
    const chat = attachRpcChat(child);
    const stopWatch = o.steerFile ? watchSteerLog(o.steerFile, chat, { intervalMs: o.steerPollMs }) : () => {};
    child.on?.("exit", stopWatch);
    return { child, chat, args, network: proxy.network, containerName: stepContainerName(o.runId), stop: () => docker(["stop", stepContainerName(o.runId)]), kill: () => docker(["kill", stepContainerName(o.runId)]), teardown };
  } catch (e) {
    o.gateway.revoke(o.runId);
    await proxy.teardown();
    throw e;
  }
}
