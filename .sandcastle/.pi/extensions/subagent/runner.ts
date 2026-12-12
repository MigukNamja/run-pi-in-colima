import * as fs from "node:fs";
import type { Message } from "@earendil-works/pi-ai";
import type { AgentConfig } from "./agents.ts";
import { getFinalOutput } from "./output.ts";
import { type SpawnHooks, type SpawnOutcome, runSubagentProcess } from "./spawn.ts";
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

export interface AgentRun {
	result: SingleResult;
	args: string[];
	cwd: string;
	hooks: SpawnHooks;
	cleanup: () => void;
}

export interface AgentRunOptions {
	agent: AgentConfig;
	agentName: string;
	task: string;
	dispatchDefaults: DispatchDefaults;
	defaultCwd: string;
	cwd: string | undefined;
	step: number | undefined;
	onUpdate: OnUpdateCallback | undefined;
	makeDetails: (results: SingleResult[]) => SubagentDetails;
}

export function unknownAgentResult(
	agents: AgentConfig[],
	agentName: string,
	task: string,
	step: number | undefined,
): SingleResult {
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

function cleanupTempPrompt(tmpPromptPath: string | null, tmpPromptDir: string | null): void {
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

export async function startAgentRun(opts: AgentRunOptions): Promise<AgentRun> {
	const result: SingleResult = {
		agent: opts.agentName,
		agentSource: opts.agent.source,
		task: opts.task,
		exitCode: 0,
		messages: [],
		stderr: "",
		usage: zeroUsage(),
		model: opts.agent.model ?? opts.dispatchDefaults.model,
		step: opts.step,
	};

	let tmpPromptDir: string | null = null;
	let tmpPromptPath: string | null = null;
	if (opts.agent.systemPrompt.trim()) {
		const tmp = await writePromptToTempFile(opts.agent.name, opts.agent.systemPrompt);
		tmpPromptDir = tmp.dir;
		tmpPromptPath = tmp.filePath;
	}

	const emitUpdate = () => {
		opts.onUpdate?.({
			content: [{ type: "text", text: getFinalOutput(result.messages) || "(running...)" }],
			details: opts.makeDetails([result]),
		});
	};

	return {
		result,
		args: buildArgs(opts.agent, opts.dispatchDefaults, opts.task, tmpPromptPath),
		cwd: opts.cwd ?? opts.defaultCwd,
		hooks: {
			onMessage: (msg) => absorbMessage(result, msg),
			onStderr: (chunk) => {
				result.stderr += chunk;
			},
			onEvent: emitUpdate,
		},
		cleanup: () => cleanupTempPrompt(tmpPromptPath, tmpPromptDir),
	};
}

export function finishAgentRun(run: AgentRun, outcome: SpawnOutcome): SingleResult {
	run.result.exitCode = outcome.exitCode;
	try {
		if (outcome.wasAborted) {
			const step = run.result.step === undefined ? "" : ` at step ${run.result.step}`;
			throw new Error(`Subagent was aborted — agent "${run.result.agent}"${step} was cancelled before it finished and returned no result; re-dispatch the task, or narrow it so it finishes sooner`);
		}
		return run.result;
	} finally {
		run.cleanup();
	}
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
	if (!agent) return unknownAgentResult(agents, agentName, task, step);

	const run = await startAgentRun({ agent, agentName, task, dispatchDefaults, defaultCwd, cwd, step, onUpdate, makeDetails });
	return finishAgentRun(run, await runSubagentProcess(run.args, run.cwd, signal, run.hooks));
}
