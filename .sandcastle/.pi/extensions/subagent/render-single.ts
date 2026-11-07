import { getMarkdownTheme } from "@earendil-works/pi-coding-agent";
import { Container, Markdown, Spacer, Text } from "@earendil-works/pi-tui";
import { formatUsageStats } from "./format.ts";
import { COLLAPSED_ITEM_COUNT } from "./limits.ts";
import { getDisplayItems, getFinalOutput, isFailedResult } from "./output.ts";
import { addToolCallLines, type RenderTheme, renderDisplayItems } from "./render-shared.ts";
import type { DisplayItem, SingleResult } from "./types.ts";

function header(r: SingleResult, isError: boolean, icon: string, theme: RenderTheme): string {
	let text = `${icon} ${theme.fg("toolTitle", theme.bold(r.agent))}${theme.fg("muted", ` (${r.agentSource})`)}`;
	if (isError && r.stopReason) text += ` ${theme.fg("error", `[${r.stopReason}]`)}`;
	return text;
}

function expandedSingle(
	r: SingleResult,
	displayItems: DisplayItem[],
	finalOutput: string,
	isError: boolean,
	icon: string,
	theme: RenderTheme,
): Container {
	const container = new Container();
	container.addChild(new Text(header(r, isError, icon, theme), 0, 0));
	if (isError && r.errorMessage) container.addChild(new Text(theme.fg("error", `Error: ${r.errorMessage}`), 0, 0));
	container.addChild(new Spacer(1));
	container.addChild(new Text(theme.fg("muted", "─── Task ───"), 0, 0));
	container.addChild(new Text(theme.fg("dim", r.task), 0, 0));
	container.addChild(new Spacer(1));
	container.addChild(new Text(theme.fg("muted", "─── Output ───"), 0, 0));

	if (displayItems.length === 0 && !finalOutput) {
		container.addChild(new Text(theme.fg("muted", "(no output)"), 0, 0));
	} else {
		addToolCallLines(container, displayItems, theme);
		if (finalOutput) {
			container.addChild(new Spacer(1));
			container.addChild(new Markdown(finalOutput.trim(), 0, 0, getMarkdownTheme()));
		}
	}

	const usageStr = formatUsageStats(r.usage, r.model);
	if (usageStr) {
		container.addChild(new Spacer(1));
		container.addChild(new Text(theme.fg("dim", usageStr), 0, 0));
	}
	return container;
}

function collapsedSingle(
	r: SingleResult,
	displayItems: DisplayItem[],
	isError: boolean,
	icon: string,
	theme: RenderTheme,
): Text {
	let text = header(r, isError, icon, theme);
	if (isError && r.errorMessage) text += `\n${theme.fg("error", `Error: ${r.errorMessage}`)}`;
	else if (displayItems.length === 0) text += `\n${theme.fg("muted", "(no output)")}`;
	else {
		text += `\n${renderDisplayItems(displayItems, false, theme, COLLAPSED_ITEM_COUNT)}`;
		if (displayItems.length > COLLAPSED_ITEM_COUNT) text += `\n${theme.fg("muted", "(Ctrl+O to expand)")}`;
	}
	const usageStr = formatUsageStats(r.usage, r.model);
	if (usageStr) text += `\n${theme.fg("dim", usageStr)}`;
	return new Text(text, 0, 0);
}

export function renderSingleResult(r: SingleResult, expanded: boolean, theme: RenderTheme): Container | Text {
	const isError = isFailedResult(r);
	const icon = isError ? theme.fg("error", "✗") : theme.fg("success", "✓");
	const displayItems = getDisplayItems(r.messages);
	const finalOutput = getFinalOutput(r.messages);

	if (expanded) return expandedSingle(r, displayItems, finalOutput, isError, icon, theme);
	return collapsedSingle(r, displayItems, isError, icon, theme);
}
