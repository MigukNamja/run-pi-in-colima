import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { advisorConfigPath } from "./model.ts";
import { activateAdvisorTools, applyExecutor, makeDefaultModel } from "./session.ts";

export type AdvisorModelsConfig = {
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

export const readConfig = (): AdvisorModelsConfig => {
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

type Picks = {
	executor: string;
	executorEffort?: string;
	advisor: string;
	advisorEffort?: string;
	fallback: string;
};

const collectExecutor = async (ctx: ExtensionContext, config: AdvisorModelsConfig, refs: string[]) => {
	const executor = await pick(ctx, "Select Executor Model", executorOptions(config.executor, refs));
	if (executor === undefined) return undefined;
	if (executor === FOLLOW_SESSION) return { executor };
	const choice = await pick(ctx, "Select Executor Reasoning/Thinking Level", effortChoices(config.executorEffort));
	if (choice === undefined) return undefined;
	return { executor, executorEffort: effortOf(choice) };
};

const collectAdvisor = async (ctx: ExtensionContext, config: AdvisorModelsConfig, refs: string[]) => {
	const advisor = await pick(ctx, "Select Advisor Model", modelOptions(config.advisor, refs));
	if (advisor === undefined) return undefined;
	const choice = await pick(ctx, "Select Advisor Reasoning/Thinking Level", effortChoices(config.advisorEffort));
	if (choice === undefined) return undefined;
	return { advisor, advisorEffort: effortOf(choice) };
};

const collectPicks = async (ctx: ExtensionContext, config: AdvisorModelsConfig, refs: string[]): Promise<Picks | undefined> => {
	const executor = await collectExecutor(ctx, config, refs);
	if (executor === undefined) return undefined;
	const advisor = await collectAdvisor(ctx, config, refs);
	if (advisor === undefined) return undefined;
	const fallback = await pick(ctx, "Select Fallback Advisor Model (optional)", fallbackOptions(config.advisorFallbackModel, refs));
	if (fallback === undefined) return undefined;
	return { ...executor, ...advisor, fallback };
};

const setOrDelete = (target: AdvisorModelsConfig, key: string, value: string | undefined) => {
	if (value === undefined) delete target[key];
	else target[key] = value;
};

const buildNext = (config: AdvisorModelsConfig, picks: Picks): AdvisorModelsConfig => {
	const next: AdvisorModelsConfig = { ...config };
	const follows = picks.executor === FOLLOW_SESSION;
	setOrDelete(next, "executor", follows ? undefined : picks.executor);
	setOrDelete(next, "executorEffort", follows ? undefined : picks.executorEffort);
	next.advisor = picks.advisor;
	setOrDelete(next, "advisorEffort", picks.advisorEffort);
	setOrDelete(next, "advisorFallbackModel", picks.fallback === NO_FALLBACK ? undefined : picks.fallback);
	return next;
};

export const persist = (next: AdvisorModelsConfig) => {
	const json = `${JSON.stringify(next, null, 2)}\n`;
	const livePath = advisorConfigPath();
	writeFileSync(livePath, json);
	const savedPaths = [livePath];
	const sandcastle = pickDir();
	if (sandcastle === undefined) {
		return { savedPaths, durableNote: " (no workspace session dir found; only the live copy was written)" };
	}
	const pickPath = join(sandcastle, PICK_FILE);
	try {
		writeFileSync(pickPath, json);
		savedPaths.push(pickPath);
		return { savedPaths, durableNote: "" };
	} catch {
		return { savedPaths, durableNote: " (the workspace pick could not be written; the live copy reverts at the next container start)" };
	}
};

const summarize = async (pi: ExtensionAPI, ctx: ExtensionContext, config: AdvisorModelsConfig, picks: Picks) => {
	if (picks.executor === FOLLOW_SESSION) {
		const removed = config.executor ? `the configured Executor ${config.executor} was removed; ` : "";
		return { summary: `${removed}the Executor follows the session model; ask_advisor and record_advisor_outcome are enabled`, severity: "info" as const };
	}
	const applied = await applyExecutor(pi, ctx, picks.executor, picks.executorEffort);
	if (applied.switched) {
		const defaulted = makeDefaultModel(picks.executor, picks.executorEffort);
		const note = defaulted ? `; ${defaulted}` : "; the main model could not be written to settings.json";
		return { summary: `${applied.message}${note}; ask_advisor and record_advisor_outcome are enabled`, severity: "info" as const };
	}
	return { summary: `${applied.message}; this session keeps its current model`, severity: "warning" as const };
};

const PERSISTENCE = "ask_advisor reads them on its next call; the next bin/tui.sh start promotes the pick to the host config and the container picks it up at boot";

const report = (ctx: ExtensionContext, saved: ReturnType<typeof persist>, outcome: Awaited<ReturnType<typeof summarize>>) => {
	const savedTo = saved.savedPaths.join(" and ");
	const { summary, severity } = outcome;
	if (severity === "warning") {
		ctx.ui.notify(`${summary}. The pick is still saved to ${savedTo}${saved.durableNote}; ${PERSISTENCE}.`, severity);
		return;
	}
	ctx.ui.notify(`Saved Executor + Advisor configurations to ${savedTo}${saved.durableNote} — ${summary}; ${PERSISTENCE}.`, severity);
};

const runAdvisorModels = async (pi: ExtensionAPI, ctx: ExtensionContext) => {
	if (!ctx.hasUI) return;
	const config = readConfig();
	const refs = availableRefs(ctx);
	if (refs.length === 0) {
		ctx.ui.notify("No selectable models are available. Configure a provider with /login or models.json, then retry.", "error");
		return;
	}
	const picks = await collectPicks(ctx, config, refs);
	if (picks === undefined) return;
	const saved = persist(buildNext(config, picks));
	activateAdvisorTools(pi);
	report(ctx, saved, await summarize(pi, ctx, config, picks));
};

const SYNC_LEVELS = new Set(EFFORT_LEVELS);

export const registerExecutorSync = (pi: ExtensionAPI) => {
	pi.on("model_select", (event: { model?: { provider?: string; id?: string } }) => {
		const config = readConfig();
		const ref = event.model?.provider && event.model.id ? `${event.model.provider}/${event.model.id}` : undefined;
		if (!config.executor || !ref || config.executor === ref) return;
		persist({ ...config, executor: ref });
	});
	pi.on("thinking_level_select", (event: { level?: string }) => {
		const config = readConfig();
		if (!config.executor || !event.level || !SYNC_LEVELS.has(event.level) || config.executorEffort === event.level) return;
		persist({ ...config, executorEffort: event.level });
	});
};

export const registerAdvisorModelsCommand = (pi: ExtensionAPI) => {
	pi.registerCommand("advisor-models", {
		description: "Select and persist the Executor, Advisor, and optional fallback models with reasoning levels",
		handler: (_args: string, ctx: ExtensionContext) => runAdvisorModels(pi, ctx),
	});
};
