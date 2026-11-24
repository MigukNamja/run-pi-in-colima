import { MANAGER_TOKEN_HEADER } from "./server-replies.mjs";

const TEXT = { type: "string", minLength: 1 };

export const MANAGER_TOOLS = [
  { name: "spawn", route: "tasks", description: "Start a run for a task", properties: { task: TEXT, model: TEXT, base: TEXT }, required: ["task"] },
  { name: "message", route: "task-message", description: "Steer a live run", properties: { taskId: TEXT, message: TEXT }, required: ["taskId", "message"] },
  { name: "cancel", route: "task-cancel", description: "Cancel a run", properties: { taskId: TEXT }, required: ["taskId"] },
  { name: "retry", route: "task-retry", description: "Re-enqueue a failed or cancelled run", properties: { taskId: TEXT }, required: ["taskId"] },
  { name: "say", route: "say", description: "Post a chat message to the user", properties: { text: TEXT, idempotencyKey: TEXT }, required: ["text"] },
  { name: "propose-landing", route: "propose-landing", description: "Propose landing a finished run; creates a pending card the user decides", properties: { taskId: TEXT, reason: TEXT, idempotencyKey: TEXT }, required: ["taskId"] },
  { name: "clarify", route: "clarify", description: "Ask one batch of clarifying questions, each with a recommended default; one round only", properties: { questions: { type: "array", minItems: 1, items: { type: "object", properties: { question: TEXT, default: TEXT }, required: ["question", "default"] } } }, required: ["questions"] },
  { name: "action", route: "actions", description: "Record an action card", properties: { body: TEXT, idempotencyKey: TEXT }, required: ["body"] },
];

export function toolDescriptors() {
  return MANAGER_TOOLS.map(({ name, description, properties, required }) => ({
    name,
    description,
    inputSchema: { type: "object", properties, required },
  }));
}

export function createToolCaller({ baseUrl, managerId, managerToken, fetchImpl = fetch }) {
  return async function callTool(name, args = {}) {
    const tool = MANAGER_TOOLS.find((t) => t.name === name);
    if (!tool) throw new Error(`unknown tool '${name}'`);
    const url = `${baseUrl}/api/vito/managers/${encodeURIComponent(managerId)}/${tool.route}`;
    const res = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json", [MANAGER_TOKEN_HEADER]: managerToken },
      body: JSON.stringify(args),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`${name} failed: ${res.status} ${text}`);
    return text ? JSON.parse(text) : {};
  };
}
