import type { UsageStats } from "./types.ts";

export function formatTokens(count: number): string {
	if (count < 1000) return count.toString();
	if (count < 10000) return `${(count / 1000).toFixed(1)}k`;
	if (count < 1000000) return `${Math.round(count / 1000)}k`;
	return `${(count / 1000000).toFixed(1)}M`;
}

const TOKEN_PARTS: Array<[keyof UsageStats, string]> = [
	["input", "↑"],
	["output", "↓"],
	["cacheRead", "R"],
	["cacheWrite", "W"],
];

export function formatUsageStats(usage: UsageStats, model?: string): string {
	const parts: string[] = [];
	if (usage.turns) parts.push(`${usage.turns} turn${usage.turns > 1 ? "s" : ""}`);
	for (const [field, prefix] of TOKEN_PARTS) {
		const count = usage[field];
		if (count) parts.push(`${prefix}${formatTokens(count)}`);
	}
	if (usage.cost) parts.push(`$${usage.cost.toFixed(4)}`);
	if (usage.contextTokens > 0) parts.push(`ctx:${formatTokens(usage.contextTokens)}`);
	if (model) parts.push(model);
	return parts.join(" ");
}
