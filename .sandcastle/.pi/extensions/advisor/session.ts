import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { splitModelRef } from "./model.ts";

export const ADVISOR_TOOLS = ["ask_advisor", "record_advisor_outcome"];

type Effort = "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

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

export const registerSessionStart = (pi: ExtensionAPI) => {
	pi.on("session_start", async () => {
		activateAdvisorTools(pi);
	});
};

export const makeDefaultModel = (executor: string, effort?: string): string | undefined => {
	const [provider, modelId] = splitModelRef(executor);
	const path = join(getAgentDir(), "settings.json");
	let settings: Record<string, unknown> = {};
	try {
		const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
		if (parsed && typeof parsed === "object") settings = parsed as Record<string, unknown>;
	} catch {
		return undefined;
	}
	settings.defaultProvider = provider;
	settings.defaultModel = modelId;
	const levels = settings.modelThinkingLevels as Record<string, string> | undefined;
	if (effort !== undefined) settings.modelThinkingLevels = { ...(levels ?? {}), [executor]: effort };
	else if (levels?.[executor] !== undefined) {
		const next = { ...levels };
		delete next[executor];
		if (Object.keys(next).length > 0) settings.modelThinkingLevels = next;
		else delete settings.modelThinkingLevels;
	}
	writeFileSync(path, `${JSON.stringify(settings, null, 2)}\n`);
	return `the main model is now ${executor} (settings.json)${effort !== undefined ? `, thinking: ${effort}` : ""}`;
};
