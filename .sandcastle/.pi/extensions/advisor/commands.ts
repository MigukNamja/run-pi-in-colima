import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { advisorConfigPath } from "./model.ts";
import { activateAdvisorTools, applyExecutor } from "./session.ts";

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

const executorOptions = (executor: string | undefined, refs: string[]): string[] =>
	executor ? [executor, ...refs.filter((ref) => ref !== executor), FOLLOW_SESSION] : [FOLLOW_SESSION, ...refs];

const fallbackOptions = (current: string | undefined, refs: string[]): string[] =>
	[...new Set([...(current ? [current] : []), NO_FALLBACK, ...refs])];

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

			const executorChoice = await pick(ctx, "Select Executor Model", executorOptions(config.executor, refs));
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

			const fallbackChoice = await pick(ctx, "Select Fallback Advisor Model (optional)", fallbackOptions(config.advisorFallbackModel, refs));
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
			let summary: string;
			let severity: "info" | "warning" = "info";
			if (executorChoice === FOLLOW_SESSION) {
				const removed = config.executor ? `the configured Executor ${config.executor} was removed; ` : "";
				summary = `${removed}the Executor follows the session model; ask_advisor and record_advisor_outcome are enabled`;
			} else {
				const applied = await applyExecutor(pi, ctx, executorChoice, executorEffort);
				if (applied.switched) {
					summary = `${applied.message}; ask_advisor and record_advisor_outcome are enabled`;
				} else {
					summary = `${applied.message}; this session keeps its current model`;
					severity = "warning";
				}
			}
			const savedTo = savedPaths.join(" and ");
			const persistence = "ask_advisor reads them on its next call; the next bin/tui.sh start promotes the pick to the host config and the container picks it up at boot";
			if (severity === "warning") {
				ctx.ui.notify(`${summary}. The pick is still saved to ${savedTo}${durableNote}; ${persistence}.`, severity);
			} else {
				ctx.ui.notify(
					`Saved Executor + Advisor configurations to ${savedTo}${durableNote} — ${summary}; ${persistence}.`,
					severity,
				);
			}
		},
	});
};
