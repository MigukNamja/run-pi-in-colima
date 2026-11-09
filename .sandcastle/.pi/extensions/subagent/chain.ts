import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import { getFinalOutput, getResultOutput, isFailedResult } from "./output.ts";
import { runSubagentProcess } from "./spawn.ts";
import { finishAgentRun, startAgentRun, unknownAgentResult } from "./runner.ts";
import type { OnUpdateCallback, RunEnv, SingleResult, SubagentDetails } from "./types.ts";

export interface ChainStep {
	agent: string;
	task: string;
	cwd?: string;
}

function chainUpdateFor(env: RunEnv, results: SingleResult[]): OnUpdateCallback | undefined {
	const onUpdate = env.onUpdate;
	if (!onUpdate) return undefined;
	return (partial) => {
		const currentResult = partial.details?.results[0];
		if (!currentResult) return;
		onUpdate({
			content: partial.content,
			details: env.makeDetails("chain")([...results, currentResult]),
		});
	};
}

function chainStoppedResult(
	env: RunEnv,
	results: SingleResult[],
	step: ChainStep,
	stepNumber: number,
	result: SingleResult,
): AgentToolResult<SubagentDetails> {
	return {
		content: [{ type: "text", text: `Chain stopped at step ${stepNumber} (${step.agent}): ${getResultOutput(result)}` }],
		details: env.makeDetails("chain")(results),
		isError: true,
	};
}

export async function runChainMode(env: RunEnv, chain: ChainStep[]): Promise<AgentToolResult<SubagentDetails>> {
	const results: SingleResult[] = [];
	let previousOutput = "";

	for (let i = 0; i < chain.length; i++) {
		const step = chain[i];
		const taskWithContext = step.task.replace(/\{previous\}/g, previousOutput);
		const agent = env.agents.find((a) => a.name === step.agent);

		if (!agent) {
			const result = unknownAgentResult(env.agents, step.agent, taskWithContext, i + 1);
			results.push(result);
			return chainStoppedResult(env, results, step, i + 1, result);
		}

		const run = await startAgentRun({
			agent,
			agentName: step.agent,
			task: taskWithContext,
			dispatchDefaults: env.dispatchDefaults,
			defaultCwd: env.cwd,
			cwd: step.cwd,
			step: i + 1,
			onUpdate: chainUpdateFor(env, results),
			makeDetails: env.makeDetails("chain"),
		});
		const outcome = await runSubagentProcess(run.args, run.cwd, env.signal, run.hooks);
		const result = finishAgentRun(run, outcome);
		results.push(result);

		if (isFailedResult(result)) {
			return chainStoppedResult(env, results, step, i + 1, result);
		}
		previousOutput = getFinalOutput(result.messages);
	}

	return {
		content: [{ type: "text", text: getFinalOutput(results[results.length - 1].messages) || "(no output)" }],
		details: env.makeDetails("chain")(results),
	};
}
