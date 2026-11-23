import { createInterface } from "node:readline";
import { createToolCaller, toolDescriptors } from "./manager-tools.mjs";

function reply(id, result) {
  return { jsonrpc: "2.0", id, result };
}

function failure(id, code, message) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

export function createForwarder(callTool) {
  return async function handle(message) {
    const { id, method, params } = message;
    if (method === "initialize") {
      return reply(id, { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "vito-manager", version: "1" } });
    }
    if (method === "tools/list") return reply(id, { tools: toolDescriptors() });
    if (method === "tools/call") {
      try {
        const out = await callTool(params?.name, params?.arguments ?? {});
        return reply(id, { content: [{ type: "text", text: JSON.stringify(out) }] });
      } catch (e) {
        return reply(id, { isError: true, content: [{ type: "text", text: e.message }] });
      }
    }
    return id === undefined ? null : failure(id, -32601, `method not found: ${method}`);
  };
}

export function serveStdio(handle, input = process.stdin, output = process.stdout) {
  const rl = createInterface({ input });
  rl.on("line", async (line) => {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      output.write(`${JSON.stringify(failure(null, -32700, "parse error"))}\n`);
      return;
    }
    const response = await handle(message).catch((e) => failure(message.id ?? null, -32603, e.message));
    if (response) output.write(`${JSON.stringify(response)}\n`);
  });
  return rl;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { VITO_STEWARD_URL, VITO_MANAGER_ID, VITO_MANAGER_TOKEN } = process.env;
  serveStdio(createForwarder(createToolCaller({ baseUrl: VITO_STEWARD_URL, managerId: VITO_MANAGER_ID, managerToken: VITO_MANAGER_TOKEN })));
}
