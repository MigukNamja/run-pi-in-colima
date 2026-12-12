import type { AgentToolResult, ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { ExtensionMode } from "@earendil-works/pi-coding-agent";
import { discoverAgents } from "./agents.ts";
import { createDetailsFactory } from "./details.ts";
import { projectAgentGate } from "./gate.ts";
import { runChainMode } from "./chain.ts";
import { runParallelMode } from "./parallel.ts";
import { runSingleMode } from "./single.ts";
import type { RunEnv, SubagentDetails, SubagentMode } from "./types.ts";
import type { SubagentParamsType } from "./schemas.ts";

type Params = SubagentParamsType;

type ToolContext = {
	cwd: string;
	model?: { provider: string; id: string };
	thinkingLevel?: ThinkingLevel;
	mode?: ExtensionMode;
	hasUI: boolean;
	isProjectTrusted: () => boolean;
	ui: { confirm: (title: string, body: string) => Promise<boolean> };
};

function availableAgents(agents: Array<{ name: string; source: string }>, withSource: boolean): string {
	if (withSource) return agents.map((a) => `${a.name} (${a.source})`).join(", ") || "none";
	return agents.map((a) => `"${a.name}"`).join(", ") || "none";
}

function hasChain(params: Params): boolean {
	return (params.chain?.length ?? 0) > 0;
}

function hasTasks(params: Params): boolean {
	return (params.tasks?.length ?? 0) > 0;
}

function hasSingle(params: Params): boolean {
	return Boolean(params.agent && params.task);
}

function modeFor(params: Params): SubagentMode {
	return hasChain(params) ? "chain" : hasTasks(params) ? "parallel" : "single";
}

function resolveMode(params: Params): SubagentMode | null {
	const modeCount = Number(hasChain(params)) + Number(hasTasks(params)) + Number(hasSingle(params));
	return modeCount === 1 ? modeFor(params) : null;
}

function invalidParams(text: string, makeDetails: RunEnv["makeDetails"], mode: SubagentMode): AgentToolResult<SubagentDetails> {
	return { content: [{ type: "text", text }], details: makeDetails(mode)([]) };
}

export async function executeSubagentTool(
	params: Params,
	signal: AbortSignal | undefined,
	onUpdate: RunEnv["onUpdate"],
	ctx: ToolContext,
): Promise<AgentToolResult<SubagentDetails>> {
	const agentScope = params.agentScope ?? "user";
	const dispatchDefaults = {
		model: ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : undefined,
		thinkingLevel: ctx.thinkingLevel,
	};
	const discovery = discoverAgents(ctx.cwd, agentScope);
	const agents = discovery.agents;
	const confirmProjectAgents = params.confirmProjectAgents ?? true;
	const makeDetails = createDetailsFactory(agentScope, discovery.projectAgentsDir);
	const mode = resolveMode(params);

	if (!mode) {
		return invalidParams(
			`Invalid parameters. Provide exactly one mode.\nAvailable agents: ${availableAgents(agents, true)}`,
			makeDetails,
			"single",
		);
	}

	const gate = await projectAgentGate(
		{ params, agents, agentScope, confirmProjectAgents, projectAgentsDir: discovery.projectAgentsDir, mode },
		ctx,
	);
	if (!gate.approved) return invalidParams(gate.message, makeDetails, gate.mode);

	const env: RunEnv = { cwd: ctx.cwd, dispatchDefaults, agents, signal, onUpdate, makeDetails };
	if (mode === "chain") return runChainMode(env, params.chain ?? []);
	if (mode === "parallel") return runParallelMode(env, params.tasks ?? []);
	if (params.agent && params.task) return runSingleMode(env, params.agent, params.task, params.cwd);
	return invalidParams(
		`Invalid parameters. Available agents: ${availableAgents(agents, true)}`,
		makeDetails,
		"single",
	);
}
