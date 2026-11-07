import * as fs from "node:fs";
import * as path from "node:path";
import type { Message } from "@earendil-works/pi-ai";
import type { AgentConfig } from "./agents.ts";
import { getFinalOutput } from "./output.ts";
import { runSubagentProcess } from "./spawn.ts";
import { writePromptToTempFile } from "./temp-prompt.ts";
import {
	type DispatchDefaults,
	type OnUpdateCallback,
	type SingleResult,
	type SubagentDetails,
	zeroUsage,
} from "./types.ts";

function absorbUsage(result: SingleResult, usage: NonNullable<Message["usage"]>): void {
	result.usage.input += usage.input || 0;
	result.usage.output += usage.output || 0;
	result.usage.cacheRead += usage.cacheRead || 0;
	result.usage.cacheWrite += usage.cacheWrite || 0;
	result.usage.cost += usage.cost?.total || 0;
	result.usage.contextTokens = usage.totalTokens || 0;
}

function absorbMessage(result: SingleResult, msg: Message): void {
	result.messages.push(msg);
	if (msg.role !== "assistant") return;

	result.usage.turns++;
	if (msg.usage) absorbUsage(result, msg.usage);
	if (!result.model && msg.model) result.model = msg.model;
	if (msg.stopReason) result.stopReason = msg.stopReason;
	if (msg.errorMessage) result.errorMessage = msg.errorMessage;
}

function buildArgs(
	agent: AgentConfig,
	dispatchDefaults: DispatchDefaults,
	task: string,
	systemPromptPath: string | null,
): string[] {
	const args: string[] = ["--mode", "json", "-p", "--no-session"];
	const inheritsDispatchConfig = !agent.model;
	const model = agent.model ?? dispatchDefaults.model;
	if (model) args.push("--model", model);
	if (inheritsDispatchConfig && dispatchDefaults.thinkingLevel) {
		args.push("--thinking", dispatchDefaults.thinkingLevel);
	}
	if (agent.tools && agent.tools.length > 0) args.push("--tools", agent.tools.join(","));
	if (systemPromptPath) args.push("--append-system-prompt", systemPromptPath);
	args.push(`Task: ${task}`);
	return args;
}

export async function runSingleAgent(
	defaultCwd: string,
	dispatchDefaults: DispatchDefaults,
	agents: AgentConfig[],
	agentName: string,
	task: string,
	cwd: string | undefined,
	step: number | undefined,
	signal: AbortSignal | undefined,
	onUpdate: OnUpdateCallback | undefined,
	makeDetails: (results: SingleResult[]) => SubagentDetails,
): Promise<SingleResult> {
	const agent = agents.find((a) => a.name === agentName);

	if (!agent) {
		const available = agents.map((a) => `"${a.name}"`).join(", ") || "none";
		return {
			agent: agentName,
			agentSource: "unknown",
			task,
			exitCode: 1,
			messages: [],
			stderr: `Unknown agent: "${agentName}". Available agents: ${available}.`,
			usage: zeroUsage(),
			step,
		};
	}

	const currentResult: SingleResult = {
		agent: agentName,
		agentSource: agent.source,
		task,
		exitCode: 0,
		messages: [],
		stderr: "",
		usage: zeroUsage(),
		model: agent.model ?? dispatchDefaults.model,
		step,
	};

	const emitUpdate = () => {
		if (onUpdate) {
			onUpdate({
				content: [{ type: "text", text: getFinalOutput(currentResult.messages) || "(running...)" }],
				details: makeDetails([currentResult]),
			});
		}
	};

	let tmpPromptDir: string | null = null;
	let tmpPromptPath: string | null = null;

	try {
		if (agent.systemPrompt.trim()) {
			const tmp = await writePromptToTempFile(agent.name, agent.systemPrompt);
			tmpPromptDir = tmp.dir;
			tmpPromptPath = tmp.filePath;
		}

		const outcome = await runSubagentProcess(
			buildArgs(agent, dispatchDefaults, task, tmpPromptPath),
			cwd ?? defaultCwd,
			signal,
			{
				onMessage: (msg) => absorbMessage(currentResult, msg),
				onStderr: (chunk) => {
					currentResult.stderr += chunk;
				},
				onEvent: emitUpdate,
			},
		);

		currentResult.exitCode = outcome.exitCode;
		if (outcome.wasAborted) throw new Error("Subagent was aborted");
		return currentResult;
	} finally {
		if (tmpPromptPath)
			try {
				fs.unlinkSync(tmpPromptPath);
			} catch {
			}
		if (tmpPromptDir)
			try {
				fs.rmdirSync(tmpPromptDir);
			} catch {
			}
	}
}
