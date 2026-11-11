import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

export type AdvisorConfig = {
	advisor?: string;
	advisorEffort?: string;
	advisorFallbackModel?: string;
	advisorOutcomeLogging?: boolean;
};

export const advisorConfigPath = (): string => join(getAgentDir(), "advisor.json");

export const readAdvisorConfig = (): AdvisorConfig => {
	try {
		const parsed = JSON.parse(readFileSync(advisorConfigPath(), "utf8")) as AdvisorConfig;
		return parsed && typeof parsed === "object" ? parsed : {};
	} catch {
		return {};
	}
};

export const splitModelRef = (ref: string): [string, string] => {
	const separator = ref.indexOf("/");
	if (separator === -1) return ["openai-codex", ref];
	return [ref.slice(0, separator), ref.slice(separator + 1)];
};

const REASONING_LEVELS = new Set(["minimal", "low", "medium", "high", "xhigh", "max"]);

const toReasoning = (effort?: string): "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | undefined => {
	if (effort && REASONING_LEVELS.has(effort)) return effort as "high";
	return undefined;
};

type StreamFn = (context: { messages: Array<{ role: string; content: string }>; systemPrompt: string }, options: Record<string, unknown>) => {
	[Symbol.asyncIterator](): AsyncIterator<{ type: string; delta?: string }>;
	result: () => Promise<{ stopReason?: string; errorMessage?: string; content?: Array<{ type: string; text?: string }> }>;
};

const resolveStreams = async (ctx, ref): Promise<StreamFn> => {
	const registry = ctx.modelRegistry;
	if (!registry) throw new Error("No model registry is available in this host.");
	const [provider, modelId] = splitModelRef(ref);
	const model = registry.find?.(provider, modelId);
	if (!model) throw new Error(`Advisor model not found: ${ref}`);
	if (typeof registry.streamSimple === "function") {
		return (context, options) => registry.streamSimple(model, context, options);
	}
	const auth = await registry.getApiKeyAndHeaders(model);
	if (!auth || auth.ok !== true) throw new Error(auth?.error ?? `No credentials for advisor model: ${ref}`);
	if (!auth.apiKey) throw new Error(`No API key for advisor model: ${ref}`);
	const compat = await import("@earendil-works/pi-ai/compat");
	return (context, options) =>
		compat.stream(model, context, {
			...options,
			apiKey: auth.apiKey,
			env: auth.env,
			headers: auth.headers,
		}) as unknown as ReturnType<StreamFn>;
};

const collectText = async (events): Promise<string> => {
	let text = "";
	for await (const event of events) {
		if (event.type === "text_delta" && typeof event.delta === "string") text += event.delta;
	}
	const response = await events.result();
	if (response?.stopReason === "aborted") throw new Error("Advisor operation cancelled.");
	if (response?.stopReason === "error") throw new Error(response.errorMessage || "Advisor stream failed.");
	if (!text.trim() && Array.isArray(response?.content)) {
		text = response.content
			.filter((part) => part.type === "text" && typeof part.text === "string")
			.map((part) => part.text)
			.join("");
	}
	return text;
};

type ConsultInput = {
	messages: Array<{ role: "user"; content: string }>;
	systemPrompt: string;
};

export const consult = async (ctx, input: ConsultInput): Promise<{ text: string; advisor: string; fellBack: boolean }> => {
	const config = readAdvisorConfig();
	if (!config.advisor) throw new Error('No advisor model configured. Set "advisor" in ~/.pi/agent/advisor.json.');
	const reasoning = toReasoning(config.advisorEffort);
	const options = reasoning ? { reasoning } : {};
	const attempts = [
		{ ref: config.advisor, fellBack: false },
		...(config.advisorFallbackModel ? [{ ref: config.advisorFallbackModel, fellBack: true }] : []),
	];
	const failures: string[] = [];
	for (const attempt of attempts) {
		try {
			const stream = await resolveStreams(ctx, attempt.ref);
			const text = (await collectText(stream({ messages: input.messages, systemPrompt: input.systemPrompt }, options))).trim();
			if (!text) throw new Error("Advisor returned no advice.");
			return { text, advisor: attempt.ref, fellBack: attempt.fellBack };
		} catch (error) {
			failures.push(`${attempt.ref}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	throw new Error(failures.join("; "));
};
