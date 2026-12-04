import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { persist, readConfig } from "./commands.ts";

const LEVELS = new Set(["minimal", "low", "medium", "high", "xhigh", "max"]);

const refOf = (model: { provider?: string; id?: string } | undefined): string | undefined =>
	model?.provider && model.id ? `${model.provider}/${model.id}` : undefined;

export const registerExecutorSync = (pi: ExtensionAPI) => {
	pi.on("model_select", (event: { model?: { provider?: string; id?: string } }) => {
		const config = readConfig();
		const ref = refOf(event.model);
		if (!config.executor || !ref || config.executor === ref) return;
		persist({ ...config, executor: ref });
	});
	pi.on("thinking_level_select", (event: { level?: string }) => {
		const config = readConfig();
		if (!config.executor || !event.level || !LEVELS.has(event.level) || config.executorEffort === event.level) return;
		persist({ ...config, executorEffort: event.level });
	});
};
