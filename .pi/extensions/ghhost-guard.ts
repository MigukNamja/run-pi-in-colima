import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const TOUCHES_GH_HOST = /(?:^|[\s;&|(`])(?:unset(?:\s+-\w+)*\s+(?:[\w]+\s+)*GH_HOST\b|(?:export\s+)?GH_HOST=|env\s+(?:-\w+\s+)*(?:-u\s+GH_HOST\b|GH_HOST=))/;

export function touchesGhHost(command: string): boolean {
	return TOUCHES_GH_HOST.test(command);
}

export default function (pi: ExtensionAPI) {
	pi.on("tool_call", async (event) => {
		if (event.toolName !== "bash") return undefined;
		const input = event.input as { command?: unknown };
		if (typeof input?.command !== "string" || !touchesGhHost(input.command)) return undefined;
		return {
			block: true,
			reason: "GH_HOST is the sandbox's proxy route: never unset or set it. Pass -R <owner/repo> to gh instead.",
		};
	});
}
