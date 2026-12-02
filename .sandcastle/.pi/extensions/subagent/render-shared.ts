import { Container, Spacer, Text } from "@earendil-works/pi-tui";
import { formatToolCall } from "./format-tool-call.ts";
import { formatUsageStats } from "./format.ts";
import { aggregateUsage } from "./output.ts";
import type { DisplayItem, SingleResult } from "./types.ts";

export interface RenderTheme {
	fg(color: any, text: string): string;
	bold(text: string): string;
}

export function toolCallLine(name: string, args: Record<string, any>, theme: RenderTheme): string {
	return theme.fg("muted", "→ ") + formatToolCall(name, args, theme.fg.bind(theme));
}

export function addToolCallLines(container: Container, items: DisplayItem[], theme: RenderTheme): void {
	for (const item of items) {
		if (item.type === "toolCall") container.addChild(new Text(toolCallLine(item.name, item.args, theme), 0, 0));
	}
}

export function renderDisplayItems(
	items: DisplayItem[],
	expanded: boolean,
	theme: RenderTheme,
	limit?: number,
): string {
	const toShow = limit ? items.slice(-limit) : items;
	const skipped = limit && items.length > limit ? items.length - limit : 0;
	let text = "";
	if (skipped > 0) text += theme.fg("muted", `... ${skipped} earlier items\n`);
	for (const item of toShow) {
		if (item.type === "text") {
			const preview = expanded ? item.text : item.text.split("\n").slice(0, 3).join("\n");
			text += `${theme.fg("toolOutput", preview)}\n`;
		} else {
			text += `${toolCallLine(item.name, item.args, theme)}\n`;
		}
	}
	return text.trimEnd();
}

export function usageTotalText(results: SingleResult[], theme: RenderTheme): string {
	const usageStr = formatUsageStats(aggregateUsage(results));
	return usageStr ? theme.fg("dim", `Total: ${usageStr}`) : "";
}

export function addUsageTotal(container: Container, results: SingleResult[], theme: RenderTheme): void {
	const total = usageTotalText(results, theme);
	if (!total) return;
	container.addChild(new Spacer(1));
	container.addChild(new Text(total, 0, 0));
}
