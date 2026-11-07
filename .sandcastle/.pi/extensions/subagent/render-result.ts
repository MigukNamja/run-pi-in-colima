import { Container, Text } from "@earendil-works/pi-tui";
import { renderChainResult } from "./render-chain.ts";
import { renderParallelResult } from "./render-parallel.ts";
import { type RenderTheme } from "./render-shared.ts";
import { renderSingleResult } from "./render-single.ts";
import type { SubagentDetails } from "./types.ts";

interface ResultLike {
	content: Array<{ type: string; text?: string }>;
	details?: unknown;
}

function fallbackText(result: ResultLike): Text {
	const text = result.content[0];
	return new Text(text?.type === "text" ? (text.text as string) : "(no output)", 0, 0);
}

export function renderSubagentResult(
	result: ResultLike,
	opts: { expanded: boolean },
	theme: RenderTheme,
): Text | Container {
	const details = result.details as SubagentDetails | undefined;
	if (!details || details.results.length === 0) return fallbackText(result);

	if (details.mode === "single" && details.results.length === 1) {
		return renderSingleResult(details.results[0], opts.expanded, theme);
	}
	if (details.mode === "chain") return renderChainResult(details, opts.expanded, theme);
	if (details.mode === "parallel") return renderParallelResult(details, opts.expanded, theme);
	return fallbackText(result);
}
