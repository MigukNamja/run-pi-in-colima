import type { AgentScope } from "./agents.ts";
import type { DetailsFactory, SingleResult, SubagentMode } from "./types.ts";

export function createDetailsFactory(agentScope: AgentScope, projectAgentsDir: string | null): DetailsFactory {
	return (mode: SubagentMode) =>
		(results: SingleResult[]) => ({
			mode,
			agentScope,
			projectAgentsDir,
			results,
		});
}
