import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { readAdvisorConfig, splitModelRef } from "./model.ts";

export const ADVISOR_TOOLS = ["ask_advisor", "record_advisor_outcome"];

type Effort = "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

type ModelLike = { provider?: string; id?: string; modelId?: string };

const RESTORED_REASONS = new Set(["startup", "new", "reload"]);

export const activateAdvisorTools = (pi: ExtensionAPI) => {
	const current = pi.getActiveTools();
	const next = [...current];
	for (const name of ADVISOR_TOOLS) {
		if (!next.includes(name)) next.push(name);
	}
	if (next.length !== current.length || next.some((name, index) => name !== current[index])) {
		pi.setActiveTools(next);
	}
};

const modelRef = (model: ModelLike | undefined): string | undefined => {
	if (!model?.provider) return undefined;
	const id = model.id ?? model.modelId;
	return id ? `${model.provider}/${id}` : undefined;
};

export const applyExecutor = async (
	pi: ExtensionAPI,
	ctx: ExtensionContext,
	executor: string,
	effort?: string,
): Promise<{ switched: boolean; message: string }> => {
	const [provider, modelId] = splitModelRef(executor);
	const model = ctx.modelRegistry?.find?.(provider, modelId);
	if (model === undefined) {
		return { switched: false, message: `the Executor was not switched — model ${executor} is not in the registry` };
	}
	if (!(await pi.setModel(model))) {
		return { switched: false, message: `the Executor was not switched — no API key for ${executor}` };
	}
	if (effort !== undefined) pi.setThinkingLevel(effort as Effort);
	return {
		switched: true,
		message: `the session model is now ${executor} (thinking: ${effort ?? "default"})`,
	};
};

export const modelPinnedByLauncher = (argv: readonly string[] = process.argv): boolean =>
	argv.some((arg) => arg === "--model" || arg.startsWith("--model="));

export const registerSessionStart = (pi: ExtensionAPI) => {
	pi.on("session_start", async (event: { reason?: string }, ctx: ExtensionContext) => {
		if (event.reason !== undefined && !RESTORED_REASONS.has(event.reason)) return;
		activateAdvisorTools(pi);
		const config = readAdvisorConfig();
		if (!config.executor || modelPinnedByLauncher()) return;
		if (modelRef(ctx.model as ModelLike | undefined) === config.executor) {
			if (config.executorEffort !== undefined) pi.setThinkingLevel(config.executorEffort as Effort);
			return;
		}
		const applied = await applyExecutor(pi, ctx, config.executor, config.executorEffort);
		ctx.ui.notify(`advisor.json Executor: ${applied.message}`, applied.switched ? "info" : "warning");
	});
};
