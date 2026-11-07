import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import { getFinalOutput, getResultOutput, isFailedResult } from "./output.ts";
import { runSingleAgent } from "./runner.ts";
import type { RunEnv, SubagentDetails } from "./types.ts";

export async function runSingleMode(
	env: RunEnv,
	agentName: string,
	task: string,
	cwd: string | undefined,
): Promise<AgentToolResult<SubagentDetails>> {
	const result = await runSingleAgent(
		env.cwd,
		env.dispatchDefaults,
		env.agents,
		agentName,
		task,
		cwd,
		undefined,
		env.signal,
		env.onUpdate,
		env.makeDetails("single"),
	);

	if (isFailedResult(result)) {
		const errorMsg = getResultOutput(result);
		return {
			content: [{ type: "text", text: `Agent ${result.stopReason || "failed"}: ${errorMsg}` }],
			details: env.makeDetails("single")([result]),
			isError: true,
		};
	}
	return {
		content: [{ type: "text", text: getFinalOutput(result.messages) || "(no output)" }],
		details: env.makeDetails("single")([result]),
	};
}
