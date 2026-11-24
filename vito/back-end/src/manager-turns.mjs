import { createToolCaller } from "./manager-tools.mjs";
import { ManagerTurn } from "./manager-turn.mjs";

function createReplyAgent() {
  return {
    async run({ message, signal, callTool }) {
      if (signal.aborted) return;
      await callTool("say", { text: `Received: ${message.trim()}` });
    },
  };
}

export function createManagerTurns({ baseUrl, managerToken, agent = createReplyAgent() }) {
  const turns = new Map();
  const turnFor = (managerId) => {
    if (!turns.has(managerId)) {
      const callTool = createToolCaller({ baseUrl: baseUrl(), managerId, managerToken });
      turns.set(managerId, new ManagerTurn({ agent, callTool, notify: (text) => callTool("say", { text }) }));
    }
    return turns.get(managerId);
  };
  return { submit: (text, managerId) => turnFor(managerId).submit(text) };
}
