import { Text } from "@earendil-works/pi-tui";
import type { AgentScope } from "./agents.ts";
import type { RenderTheme } from "./render-shared.ts";

interface CallArgs {
	agent?: string;
	task?: string;
	tasks?: Array<{ agent: string; task: string }>;
	chain?: Array<{ agent: string; task: string }>;
	agentScope?: AgentScope;
}

function preview(text: string, limit: number): string {
	return text.length > limit ? `${text.slice(0, limit)}...` : text;
}

function chainPreviewText(args: CallArgs, scope: AgentScope, theme: RenderTheme): string {
	const chain = args.chain ?? [];
	let text =
		theme.fg("toolTitle", theme.bold("subagent ")) +
		theme.fg("accent", `chain (${chain.length} steps)`) +
		theme.fg("muted", ` [${scope}]`);
	for (let i = 0; i < Math.min(chain.length, 3); i++) {
		const step = chain[i];
		const cleanTask = step.task.replace(/\{previous\}/g, "").trim();
		text +=
			"\n  " +
			theme.fg("muted", `${i + 1}.`) +
			" " +
			theme.fg("accent", step.agent) +
			theme.fg("dim", ` ${preview(cleanTask, 40)}`);
	}
	if (chain.length > 3) text += `\n  ${theme.fg("muted", `... +${chain.length - 3} more`)}`;
	return text;
}

function parallelPreviewText(tasks: Array<{ agent: string; task: string }>, scope: AgentScope, theme: RenderTheme): string {
	let text =
		theme.fg("toolTitle", theme.bold("subagent ")) +
		theme.fg("accent", `parallel (${tasks.length} tasks)`) +
		theme.fg("muted", ` [${scope}]`);
	for (const t of tasks.slice(0, 3)) {
		text += `\n  ${theme.fg("accent", t.agent)}${theme.fg("dim", ` ${preview(t.task, 40)}`)}`;
	}
	if (tasks.length > 3) text += `\n  ${theme.fg("muted", `... +${tasks.length - 3} more`)}`;
	return text;
}

function singlePreviewText(args: CallArgs, scope: AgentScope, theme: RenderTheme): string {
	const agentName = args.agent || "...";
	const taskPreview = args.task ? preview(args.task, 60) : "...";
	let text =
		theme.fg("toolTitle", theme.bold("subagent ")) +
		theme.fg("accent", agentName) +
		theme.fg("muted", ` [${scope}]`);
	text += `\n  ${theme.fg("dim", taskPreview)}`;
	return text;
}

export function renderCall(args: CallArgs, theme: RenderTheme): Text {
	const scope: AgentScope = args.agentScope ?? "user";
	if (args.chain && args.chain.length > 0) return new Text(chainPreviewText(args, scope, theme), 0, 0);
	if (args.tasks && args.tasks.length > 0) return new Text(parallelPreviewText(args.tasks, scope, theme), 0, 0);
	return new Text(singlePreviewText(args, scope, theme), 0, 0);
}
