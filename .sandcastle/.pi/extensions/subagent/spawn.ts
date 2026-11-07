import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import type { Message } from "@earendil-works/pi-ai";

export interface SpawnHooks {
	onMessage: (msg: Message) => void;
	onStderr: (chunk: string) => void;
	onEvent: () => void;
}

export interface SpawnOutcome {
	exitCode: number;
	wasAborted: boolean;
}

export function getPiInvocation(args: string[]): { command: string; args: string[] } {
	const currentScript = process.argv[1];
	const isBunVirtualScript = currentScript?.startsWith("/$bunfs/root/");
	if (currentScript && !isBunVirtualScript && fs.existsSync(currentScript)) {
		return { command: process.execPath, args: [currentScript, ...args] };
	}

	const execName = path.basename(process.execPath).toLowerCase();
	const isGenericRuntime = /^(node|bun)(\.exe)?$/.test(execName);
	if (!isGenericRuntime) {
		return { command: process.execPath, args };
	}

	return { command: "pi", args };
}

function parseEvent(line: string): any {
	if (!line.trim()) return null;
	try {
		return JSON.parse(line);
	} catch {
		return null;
	}
}

function processLine(line: string, hooks: SpawnHooks): void {
	const event = parseEvent(line);
	if (!event) return;
	if (event.type !== "message_end" && event.type !== "tool_result_end") return;
	if (!event.message) return;
	hooks.onMessage(event.message as Message);
	hooks.onEvent();
}

function lineReader(hooks: SpawnHooks) {
	let buffer = "";
	return {
		push(chunk: string) {
			buffer += chunk;
			const lines = buffer.split("\n");
			buffer = lines.pop() || "";
			for (const line of lines) processLine(line, hooks);
		},
		flush() {
			if (buffer.trim()) processLine(buffer, hooks);
		},
	};
}

function wireAbort(proc: ReturnType<typeof spawn>, signal: AbortSignal, onAbort: () => void): void {
	const killProc = () => {
		onAbort();
		proc.kill("SIGTERM");
		setTimeout(() => {
			if (!proc.killed) proc.kill("SIGKILL");
		}, 5000);
	};
	if (signal.aborted) killProc();
	else signal.addEventListener("abort", killProc, { once: true });
}

export function runSubagentProcess(
	args: string[],
	cwd: string,
	signal: AbortSignal | undefined,
	hooks: SpawnHooks,
): Promise<SpawnOutcome> {
	return new Promise<SpawnOutcome>((resolve) => {
		const invocation = getPiInvocation(args);
		const proc = spawn(invocation.command, invocation.args, {
			cwd,
			shell: false,
			stdio: ["ignore", "pipe", "pipe"],
		});
		let wasAborted = false;
		const reader = lineReader(hooks);

		proc.stdout.on("data", (data) => reader.push(data.toString()));
		proc.stderr.on("data", (data) => hooks.onStderr(data.toString()));
		proc.on("close", (code) => {
			reader.flush();
			resolve({ exitCode: code ?? 0, wasAborted });
		});
		proc.on("error", () => resolve({ exitCode: 1, wasAborted }));
		if (signal) wireAbort(proc, signal, () => (wasAborted = true));
	});
}
