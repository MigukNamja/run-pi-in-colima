import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import { getFinalOutput, getResultOutput, isFailedResult } from "./output.ts";
import { runSingleAgent } from "./runner.ts";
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

export async function runChainMode(env: RunEnv, chain: ChainStep[]): Promise<AgentToolResult<SubagentDetails>> {
	const results: SingleResult[] = [];
	let previousOutput = "";

	for (let i = 0; i < chain.length; i++) {
		const step = chain[i];
		const taskWithContext = step.task.replace(/\{previous\}/g, previousOutput);

		const result = await runSingleAgent(
			env.cwd,
			env.dispatchDefaults,
			env.agents,
			step.agent,
			taskWithContext,
			step.cwd,
			i + 1,
			env.signal,
			chainUpdateFor(env, results),
			env.makeDetails("chain"),
		);
		results.push(result);

		if (isFailedResult(result)) {
			return {
				content: [
					{ type: "text", text: `Chain stopped at step ${i + 1} (${step.agent}): ${getResultOutput(result)}` },
				],
				details: env.makeDetails("chain")(results),
				isError: true,
			};
		}
		previousOutput = getFinalOutput(result.messages);
	}

	return {
		content: [{ type: "text", text: getFinalOutput(results[results.length - 1].messages) || "(no output)" }],
		details: env.makeDetails("chain")(results),
	};
}
