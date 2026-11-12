import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { advisorConfigPath } from "./model.ts";

type AdvisorModelsConfig = {
	advisor?: string;
	advisorEffort?: string;
	advisorFallbackModel?: string;
	executor?: string;
	executorEffort?: string;
	[key: string]: unknown;
};

const FOLLOW_SESSION = "(follow the session model)";
const NO_FALLBACK = "(no fallback)";
const DEFAULT_EFFORT = "Default (Model Default)";
const SELECTED = "✓ ";
const EFFORT_LEVELS = ["minimal", "low", "medium", "high", "xhigh", "max"];
const PICK_FILE = "advisor.pick.json";
const ADVISOR_TOOLS = ["ask_advisor", "record_advisor_outcome"];

const activateAdvisorTools = (pi: ExtensionAPI) => {
	const current = pi.getActiveTools();
	const next = [...current];
	for (const name of ADVISOR_TOOLS) {
		if (!next.includes(name)) next.push(name);
	}
	if (next.length !== current.length || next.some((name, index) => name !== current[index])) {
		pi.setActiveTools(next);
	}
};

const modelOf = (ctx: ExtensionContext, ref: string) => {
	const cut = ref.indexOf("/");
	if (cut <= 0) return undefined;
	return ctx.modelRegistry.find(ref.slice(0, cut), ref.slice(cut + 1));
};

const readConfig = (): AdvisorModelsConfig => {
	try {
		const parsed = JSON.parse(readFileSync(advisorConfigPath(), "utf8"));
		return parsed && typeof parsed === "object" ? (parsed as AdvisorModelsConfig) : {};
	} catch {
		return {};
	}
};

const pickDir = (): string | undefined => {
	const sessionDir = process.env.PI_CODING_AGENT_SESSION_DIR;
	if (!sessionDir) return undefined;
	const sandcastle = resolve(sessionDir, "..");
	if (basename(sandcastle) !== ".sandcastle" || !existsSync(sandcastle)) return undefined;
	return sandcastle;
};

const availableRefs = (ctx: ExtensionContext): string[] => {
	const registry = ctx.modelRegistry as { getAvailable?: () => Array<{ provider: string; id: string }> } | undefined;
	const models = typeof registry?.getAvailable === "function" ? registry.getAvailable() : [];
	return [...new Set(models.map((model) => `${model.provider}/${model.id}`))].sort((left, right) => left.localeCompare(right));
};

const effortChoices = (current?: string): string[] => {
	const label = current ?? DEFAULT_EFFORT;
	return [SELECTED + label, ...EFFORT_LEVELS.filter((level) => level !== label)];
};

const effortOf = (choice: string): string | undefined => {
	const value = choice.startsWith(SELECTED) ? choice.slice(SELECTED.length) : choice;
	return value === DEFAULT_EFFORT ? undefined : value;
};

const modelOptions = (current: string | undefined, refs: string[], extra: string[] = []): string[] =>
	[...new Set([...extra, ...(current ? [current] : []), ...refs])];

const pick = async (ctx: ExtensionContext, title: string, options: string[]): Promise<string | undefined> => {
	const choice = await ctx.ui.select(title, options);
	return choice || undefined;
};

export const registerAdvisorModelsCommand = (pi: ExtensionAPI) => {
	pi.registerCommand("advisor-models", {
		description: "Select and persist the Executor, Advisor, and optional fallback models with reasoning levels",
		handler: async (_args: string, ctx: ExtensionContext) => {
			if (!ctx.hasUI) return;
			const config = readConfig();
			const refs = availableRefs(ctx);
			if (refs.length === 0) {
				ctx.ui.notify("No selectable models are available. Configure a provider with /login or models.json, then retry.", "error");
				return;
			}

			const executorChoice = await pick(ctx, "Select Executor Model", modelOptions(config.executor, refs, [FOLLOW_SESSION]));
			if (executorChoice === undefined) return;
			let executorEffort: string | undefined;
			if (executorChoice !== FOLLOW_SESSION) {
				const choice = await pick(ctx, "Select Executor Reasoning/Thinking Level", effortChoices(config.executorEffort));
				if (choice === undefined) return;
				executorEffort = effortOf(choice);
			}

			const advisorChoice = await pick(ctx, "Select Advisor Model", modelOptions(config.advisor, refs));
			if (advisorChoice === undefined) return;
			const advisorEffortChoice = await pick(ctx, "Select Advisor Reasoning/Thinking Level", effortChoices(config.advisorEffort));
			if (advisorEffortChoice === undefined) return;

			const fallbackChoice = await pick(ctx, "Select Fallback Advisor Model (optional)", modelOptions(config.advisorFallbackModel, refs, [NO_FALLBACK]));
			if (fallbackChoice === undefined) return;

			const next: AdvisorModelsConfig = { ...config };
			if (executorChoice === FOLLOW_SESSION) {
				delete next.executor;
				delete next.executorEffort;
			} else {
				next.executor = executorChoice;
				if (executorEffort === undefined) delete next.executorEffort;
				else next.executorEffort = executorEffort;
			}
			next.advisor = advisorChoice;
			const advisorEffort = effortOf(advisorEffortChoice);
			if (advisorEffort === undefined) delete next.advisorEffort;
			else next.advisorEffort = advisorEffort;
			if (fallbackChoice === NO_FALLBACK) delete next.advisorFallbackModel;
			else next.advisorFallbackModel = fallbackChoice;

			const json = `${JSON.stringify(next, null, 2)}\n`;
			const livePath = advisorConfigPath();
			writeFileSync(livePath, json);
			const savedPaths = [livePath];
			let durableNote = "";
			const sandcastle = pickDir();
			if (sandcastle === undefined) {
				durableNote = " (no workspace session dir found; only the live copy was written)";
			} else {
				const pickPath = join(sandcastle, PICK_FILE);
				try {
					writeFileSync(pickPath, json);
					savedPaths.push(pickPath);
				} catch {
					durableNote = " (the workspace pick could not be written; the live copy reverts at the next container start)";
				}
			}
			activateAdvisorTools(pi);
			let activation = "";
			if (executorChoice === FOLLOW_SESSION) {
				activation = "the Executor follows the session model; ask_advisor and record_advisor_outcome are enabled";
			} else {
				const model = modelOf(ctx, executorChoice);
				if (model === undefined) {
					activation = `the Executor was not switched — model ${executorChoice} is not in the registry`;
				} else if (!(await pi.setModel(model))) {
					activation = `the Executor was not switched — no API key for ${executorChoice}`;
				} else {
					if (executorEffort !== undefined) {
						pi.setThinkingLevel(executorEffort as Parameters<ExtensionAPI["setThinkingLevel"]>[0]);
					}
					activation = `the session model is now ${executorChoice} (thinking: ${executorEffort ?? "default"}); ask_advisor and record_advisor_outcome are enabled`;
				}
			}
			ctx.ui.notify(
				`Saved Executor + Advisor configurations to ${savedPaths.join(" and ")}${durableNote} — ${activation}; ask_advisor reads them on its next call; the next bin/tui.sh start promotes the pick to the host config and the container picks it up at boot.`,
				"info",
			);
		},
	});
};
