import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import { MAX_CONCURRENCY, MAX_PARALLEL_TASKS } from "./limits.ts";
import { getResultOutput, isFailedResult, truncateParallelOutput } from "./output.ts";
import { mapWithConcurrencyLimit } from "./concurrency.ts";
import { runSingleAgent } from "./runner.ts";
import { type RunEnv, type SingleResult, type SubagentDetails, zeroUsage } from "./types.ts";

export interface TaskSpec {
	agent: string;
	task: string;
	cwd?: string;
}

function placeholder(t: TaskSpec): SingleResult {
	return {
		agent: t.agent,
		agentSource: "unknown",
		task: t.task,
		exitCode: -1,
		messages: [],
		stderr: "",
		usage: zeroUsage(),
	};
}

function parallelUpdateEmitter(env: RunEnv, allResults: SingleResult[]) {
	const onUpdate = env.onUpdate;
	return () => {
		if (!onUpdate) return;
		const running = allResults.filter((r) => r.exitCode === -1).length;
		const done = allResults.filter((r) => r.exitCode !== -1).length;
		onUpdate({
			content: [{ type: "text", text: `Parallel: ${done}/${allResults.length} done, ${running} running...` }],
			details: env.makeDetails("parallel")([...allResults]),
		});
	};
}

function summarize(r: SingleResult): string {
	const output = truncateParallelOutput(getResultOutput(r));
	const status = isFailedResult(r)
		? `failed${r.stopReason && r.stopReason !== "end" ? ` (${r.stopReason})` : ""}`
		: "completed";
	return `### [${r.agent}] ${status}\n\n${output}`;
}

export async function runParallelMode(env: RunEnv, tasks: TaskSpec[]): Promise<AgentToolResult<SubagentDetails>> {
	if (tasks.length > MAX_PARALLEL_TASKS) {
		return {
			content: [
				{
					type: "text",
					text: `Too many parallel tasks (${tasks.length}). Max is ${MAX_PARALLEL_TASKS}.`,
				},
			],
			details: env.makeDetails("parallel")([]),
		};
	}

	const allResults: SingleResult[] = tasks.map(placeholder);
	const emitParallelUpdate = parallelUpdateEmitter(env, allResults);

	const results = await mapWithConcurrencyLimit(tasks, MAX_CONCURRENCY, async (t, index) => {
		const result = await runSingleAgent(
			env.cwd,
			env.dispatchDefaults,
			env.agents,
			t.agent,
			t.task,
			t.cwd,
			undefined,
			env.signal,
			(partial) => {
				if (partial.details?.results[0]) {
					allResults[index] = partial.details.results[0];
					emitParallelUpdate();
				}
			},
			env.makeDetails("parallel"),
		);
		allResults[index] = result;
		emitParallelUpdate();
		return result;
	});

	const successCount = results.filter((r) => !isFailedResult(r)).length;
	const summaries = results.map(summarize);
	return {
		content: [
			{
				type: "text",
				text: `Parallel: ${successCount}/${results.length} succeeded\n\n${summaries.join("\n\n---\n\n")}`,
			},
		],
		details: env.makeDetails("parallel")(results),
	};
}
