import { getMarkdownTheme } from "@earendil-works/pi-coding-agent";
import { Container, Markdown, Spacer, Text } from "@earendil-works/pi-tui";
import { formatUsageStats } from "./format.ts";
import { aggregateUsage, getDisplayItems, getFinalOutput } from "./output.ts";
import { addToolCallLines, type RenderTheme, renderDisplayItems } from "./render-shared.ts";
import type { SingleResult, SubagentDetails } from "./types.ts";

function stepTitle(r: SingleResult, theme: RenderTheme): string {
	const rIcon = r.exitCode === 0 ? theme.fg("success", "✓") : theme.fg("error", "✗");
	return `${theme.fg("muted", `─── Step ${r.step}: `)}${theme.fg("accent", r.agent)} ${rIcon}`;
}

function chainHeader(icon: string, successCount: number, total: number, theme: RenderTheme): string {
	return (
		icon +
		" " +
		theme.fg("toolTitle", theme.bold("chain ")) +
		theme.fg("accent", `${successCount}/${total} steps`)
	);
}

function expandedChain(details: SubagentDetails, theme: RenderTheme, icon: string): Container {
	const successCount = details.results.filter((r) => r.exitCode === 0).length;
	const container = new Container();
	container.addChild(new Text(chainHeader(icon, successCount, details.results.length, theme), 0, 0));

	for (const r of details.results) {
		const displayItems = getDisplayItems(r.messages);
		const finalOutput = getFinalOutput(r.messages);

		container.addChild(new Spacer(1));
		container.addChild(new Text(stepTitle(r, theme), 0, 0));
		container.addChild(new Text(theme.fg("muted", "Task: ") + theme.fg("dim", r.task), 0, 0));
		addToolCallLines(container, displayItems, theme);

		if (finalOutput) {
			container.addChild(new Spacer(1));
			container.addChild(new Markdown(finalOutput.trim(), 0, 0, getMarkdownTheme()));
		}

		const stepUsage = formatUsageStats(r.usage, r.model);
		if (stepUsage) container.addChild(new Text(theme.fg("dim", stepUsage), 0, 0));
	}

	const usageStr = formatUsageStats(aggregateUsage(details.results));
	if (usageStr) {
		container.addChild(new Spacer(1));
		container.addChild(new Text(theme.fg("dim", `Total: ${usageStr}`), 0, 0));
	}
	return container;
}

function collapsedChain(details: SubagentDetails, theme: RenderTheme, icon: string): Text {
	const successCount = details.results.filter((r) => r.exitCode === 0).length;
	let text = chainHeader(icon, successCount, details.results.length, theme);

	for (const r of details.results) {
		const displayItems = getDisplayItems(r.messages);
		text += `\n\n${stepTitle(r, theme)}`;
		if (displayItems.length === 0) text += `\n${theme.fg("muted", "(no output)")}`;
		else text += `\n${renderDisplayItems(displayItems, false, theme, 5)}`;
	}

	const usageStr = formatUsageStats(aggregateUsage(details.results));
	if (usageStr) text += `\n\n${theme.fg("dim", `Total: ${usageStr}`)}`;
	text += `\n${theme.fg("muted", "(Ctrl+O to expand)")}`;
	return new Text(text, 0, 0);
}

export function renderChainResult(details: SubagentDetails, expanded: boolean, theme: RenderTheme): Container | Text {
	const successCount = details.results.filter((r) => r.exitCode === 0).length;
	const icon = successCount === details.results.length ? theme.fg("success", "✓") : theme.fg("error", "✗");
	if (expanded) return expandedChain(details, theme, icon);
	return collapsedChain(details, theme, icon);
}
