import { getMarkdownTheme } from "@earendil-works/pi-coding-agent";
import { Container, Markdown, Spacer, Text } from "@earendil-works/pi-tui";
import { formatUsageStats } from "./format.ts";
import { aggregateUsage, getDisplayItems, getFinalOutput, isFailedResult } from "./output.ts";
import { addToolCallLines, type RenderTheme, renderDisplayItems } from "./render-shared.ts";
import type { SingleResult, SubagentDetails } from "./types.ts";

interface ParallelStatus {
	running: number;
	successCount: number;
	failCount: number;
	isRunning: boolean;
	icon: string;
	status: string;
}

function parallelStatus(details: SubagentDetails, theme: RenderTheme): ParallelStatus {
	const running = details.results.filter((r) => r.exitCode === -1).length;
	const successCount = details.results.filter((r) => r.exitCode !== -1 && !isFailedResult(r)).length;
	const failCount = details.results.filter((r) => r.exitCode !== -1 && isFailedResult(r)).length;
	const isRunning = running > 0;
	const icon = isRunning
		? theme.fg("warning", "⏳")
		: failCount > 0
			? theme.fg("warning", "◐")
			: theme.fg("success", "✓");
	const status = isRunning
		? `${successCount + failCount}/${details.results.length} done, ${running} running`
		: `${successCount}/${details.results.length} tasks`;
	return { running, successCount, failCount, isRunning, icon, status };
}

function parallelHeader(icon: string, status: string, theme: RenderTheme): string {
	return `${icon} ${theme.fg("toolTitle", theme.bold("parallel "))}${theme.fg("accent", status)}`;
}

function expandedParallel(details: SubagentDetails, theme: RenderTheme, view: ParallelStatus): Container {
	const container = new Container();
	container.addChild(new Text(parallelHeader(view.icon, view.status, theme), 0, 0));

	for (const r of details.results) {
		const rIcon = isFailedResult(r) ? theme.fg("error", "✗") : theme.fg("success", "✓");
		const displayItems = getDisplayItems(r.messages);
		const finalOutput = getFinalOutput(r.messages);

		container.addChild(new Spacer(1));
		container.addChild(new Text(`${theme.fg("muted", "─── ") + theme.fg("accent", r.agent)} ${rIcon}`, 0, 0));
		container.addChild(new Text(theme.fg("muted", "Task: ") + theme.fg("dim", r.task), 0, 0));
		addToolCallLines(container, displayItems, theme);

		if (finalOutput) {
			container.addChild(new Spacer(1));
			container.addChild(new Markdown(finalOutput.trim(), 0, 0, getMarkdownTheme()));
		}

		const taskUsage = formatUsageStats(r.usage, r.model);
		if (taskUsage) container.addChild(new Text(theme.fg("dim", taskUsage), 0, 0));
	}

	const usageStr = formatUsageStats(aggregateUsage(details.results));
	if (usageStr) {
		container.addChild(new Spacer(1));
		container.addChild(new Text(theme.fg("dim", `Total: ${usageStr}`), 0, 0));
	}
	return container;
}

function taskIcon(r: SingleResult, theme: RenderTheme): string {
	if (r.exitCode === -1) return theme.fg("warning", "⏳");
	return isFailedResult(r) ? theme.fg("error", "✗") : theme.fg("success", "✓");
}

function collapsedParallel(
	details: SubagentDetails,
	expanded: boolean,
	theme: RenderTheme,
	view: ParallelStatus,
): Text {
	let text = parallelHeader(view.icon, view.status, theme);
	for (const r of details.results) {
		const displayItems = getDisplayItems(r.messages);
		text += `\n\n${theme.fg("muted", "─── ")}${theme.fg("accent", r.agent)} ${taskIcon(r, theme)}`;
		if (displayItems.length === 0) {
			text += `\n${theme.fg("muted", r.exitCode === -1 ? "(running...)" : "(no output)")}`;
		} else {
			text += `\n${renderDisplayItems(displayItems, false, theme, 5)}`;
		}
	}
	if (!view.isRunning) {
		const usageStr = formatUsageStats(aggregateUsage(details.results));
		if (usageStr) text += `\n\n${theme.fg("dim", `Total: ${usageStr}`)}`;
	}
	if (!expanded) text += `\n${theme.fg("muted", "(Ctrl+O to expand)")}`;
	return new Text(text, 0, 0);
}

export function renderParallelResult(
	details: SubagentDetails,
	expanded: boolean,
	theme: RenderTheme,
): Container | Text {
	const view = parallelStatus(details, theme);
	if (expanded && !view.isRunning) return expandedParallel(details, theme, view);
	return collapsedParallel(details, expanded, theme, view);
}
