import type { ExtensionMode } from "@earendil-works/pi-coding-agent";
import type { AgentConfig, AgentScope } from "./agents.ts";
import type { SubagentMode } from "./types.ts";
import type { SubagentParamsType } from "./schemas.ts";

type Params = SubagentParamsType;

export type GateOutcome = { approved: true } | { approved: false; message: string; mode: SubagentMode };

export interface GateRequest {
	params: Params;
	agents: AgentConfig[];
	agentScope: AgentScope;
	confirmProjectAgents: boolean;
	projectAgentsDir: string | null;
	mode: SubagentMode;
}

export interface GateContext {
	mode?: ExtensionMode;
	hasUI: boolean;
	isProjectTrusted: () => boolean;
	ui: { confirm: (title: string, body: string) => Promise<boolean> };
}

const CANCELED = "Canceled: project-local agents not approved.";

function gateApplies(req: GateRequest, ctx: GateContext): boolean {
	const projectScope = req.agentScope === "project" || req.agentScope === "both";
	return projectScope && req.confirmProjectAgents && !ctx.isProjectTrusted();
}

function answersDialogs(ctx: GateContext): boolean {
	return ctx.hasUI && ctx.mode === "tui";
}

function unanswered(ctx: GateContext, names: string, dir: string): string {
	return (
		`Error: this session (mode: ${ctx.mode ?? "unknown"}) cannot answer the project-agent approval dialog, ` +
		`so the project-local agents (${names}) in ${dir} were not dispatched. Do NOT treat this as a decline; ` +
		`the repository is not trusted. Ask the user to trust it, or dispatch a user-scope agent instead.`
	);
}

function requestedAgentNames(params: Params): Set<string> {
	const names = new Set<string>();
	if (params.chain) for (const step of params.chain) names.add(step.agent);
	if (params.tasks) for (const t of params.tasks) names.add(t.agent);
	if (params.agent) names.add(params.agent);
	return names;
}

function projectAgentsRequested(agents: AgentConfig[], names: Set<string>): AgentConfig[] {
	return Array.from(names)
		.map((name) => agents.find((a) => a.name === name))
		.filter((a): a is AgentConfig => a?.source === "project");
}

export async function projectAgentGate(req: GateRequest, ctx: GateContext): Promise<GateOutcome> {
	if (!gateApplies(req, ctx)) return { approved: true };

	const requested = projectAgentsRequested(req.agents, requestedAgentNames(req.params));
	if (requested.length === 0) return { approved: true };

	const names = requested.map((a) => a.name).join(", ");
	const dir = req.projectAgentsDir ?? "(unknown)";
	if (!answersDialogs(ctx)) return { approved: false, message: unanswered(ctx, names, dir), mode: req.mode };

	const ok = await ctx.ui.confirm(
		"Run project-local agents?",
		`Agents: ${names}\nSource: ${dir}\n\nProject agents are repo-controlled. Only continue for trusted repositories.`,
	);
	return ok ? { approved: true } : { approved: false, message: CANCELED, mode: req.mode };
}
