import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { CONFIG_DIR_NAME, getAgentDir } from "@earendil-works/pi-coding-agent";
import * as path from "node:path";
import { executeSubagentTool } from "./execute.ts";
import { renderCall } from "./render-call.ts";
import { renderSubagentResult } from "./render-result.ts";
import { SubagentParams } from "./schemas.ts";

type SubagentToolDefinition = Parameters<ExtensionAPI["registerTool"]>[0];

export function subagentTool(): SubagentToolDefinition {
	return {
		name: "subagent",
		label: "Subagent",
		description: [
			"Delegate tasks to specialized subagents with isolated context.",
			"Modes: single (agent + task), parallel (tasks array), chain (sequential with {previous} placeholder).",
			`Default agent scope is "user" (from ${path.join(getAgentDir(), "agents")}).`,
			`To enable project-local agents in ${CONFIG_DIR_NAME}/agents, set agentScope: "both" (or "project").`,
		].join(" "),
		parameters: SubagentParams,

		async execute(_toolCallId, params, signal, onUpdate, ctx) {
			return executeSubagentTool(params, signal, onUpdate, ctx);
		},

		renderCall(args, theme, _context) {
			return renderCall(args, theme);
		},

		renderResult(result, { expanded }, theme, _context) {
			return renderSubagentResult(result, { expanded }, theme);
		},
	};
}
