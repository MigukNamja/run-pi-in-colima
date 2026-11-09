import type { Message } from "@earendil-works/pi-ai";
import { PER_TASK_OUTPUT_CAP } from "./limits.ts";
import type { DisplayItem, SingleResult, UsageStats } from "./types.ts";

function lastAssistantText(msg: Message): string | undefined {
	if (msg.role !== "assistant") return undefined;
	for (const part of msg.content) {
		if (part.type === "text") return part.text;
	}
	return undefined;
}

export function getFinalOutput(messages: Message[]): string {
	for (let i = messages.length - 1; i >= 0; i--) {
		const text = lastAssistantText(messages[i]);
		if (text !== undefined) return text;
	}
	return "";
}

export function isFailedResult(result: SingleResult): boolean {
	return result.exitCode !== 0 || result.stopReason === "error" || result.stopReason === "aborted";
}

export function getResultOutput(result: SingleResult): string {
	if (isFailedResult(result)) {
		return result.errorMessage || result.stderr || getFinalOutput(result.messages) || "(no output)";
	}
	return getFinalOutput(result.messages) || "(no output)";
}

export function truncateParallelOutput(output: string): string {
	const byteLength = Buffer.byteLength(output, "utf8");
	if (byteLength <= PER_TASK_OUTPUT_CAP) return output;

	let truncated = output.slice(0, PER_TASK_OUTPUT_CAP);
	while (Buffer.byteLength(truncated, "utf8") > PER_TASK_OUTPUT_CAP) {
		truncated = truncated.slice(0, -1);
	}
	return `${truncated}\n\n[Output truncated: ${byteLength - Buffer.byteLength(truncated, "utf8")} bytes omitted. Full output preserved in tool details.]`;
}

function contentToItems(content: Message["content"]): DisplayItem[] {
	const items: DisplayItem[] = [];
	for (const part of content) {
		if (part.type === "text") items.push({ type: "text", text: part.text });
		else if (part.type === "toolCall") items.push({ type: "toolCall", name: part.name, args: part.arguments });
	}
	return items;
}

export function getDisplayItems(messages: Message[]): DisplayItem[] {
	const items: DisplayItem[] = [];
	for (const msg of messages) {
		if (msg.role === "assistant") items.push(...contentToItems(msg.content));
	}
	return items;
}

export function aggregateUsage(results: SingleResult[]): UsageStats {
	const total: UsageStats = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, turns: 0 };
	for (const r of results) {
		total.input += r.usage.input;
		total.output += r.usage.output;
		total.cacheRead += r.usage.cacheRead;
		total.cacheWrite += r.usage.cacheWrite;
		total.cost += r.usage.cost;
		total.turns += r.usage.turns;
	}
	return total;
}
