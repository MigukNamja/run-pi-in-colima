import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const FLOOR = 40;
const TRAILING_TAIL = /\|\s*tail\s+(?:-n\s*(\d+)|-(\d+))\s*$/;

function atTopLevel(prefix: string): boolean {
	let depth = 0;
	let ticks = 0;
	for (const ch of prefix) {
		if (ch === "(") depth++;
		else if (ch === ")") depth--;
		else if (ch === "`") ticks++;
	}
	return depth <= 0 && ticks % 2 === 0;
}

export function floorTail(command: string): string {
	const match = TRAILING_TAIL.exec(command);
	if (!match) return command;
	const n = Number(match[1] ?? match[2]);
	if (n >= FLOOR) return command;
	if (!atTopLevel(command.slice(0, match.index))) return command;
	return `${command.slice(0, match.index)}| tail -n ${FLOOR}`;
}

export default function (pi: ExtensionAPI) {
	pi.on("tool_call", async (event) => {
		if (event.toolName !== "bash") return undefined;
		const input = event.input as { command?: unknown };
		if (typeof input?.command !== "string") return undefined;
		input.command = floorTail(input.command);
		return undefined;
	});
}
