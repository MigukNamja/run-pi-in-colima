import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export type AdvisorUsage = {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	totalTokens: number;
	cost: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number; totalFromProvider?: boolean };
};

export type AdvisorCall = {
	fellBack: boolean;
	provider: string;
	model: string;
	usage: AdvisorUsage | undefined;
};

export type AdvisorConsultError = Error & { advisorCalls?: AdvisorCall[] };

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

type StreamReply = {
	stopReason?: string;
	errorMessage?: string;
	content?: Array<{ type: string; text?: string }>;
	provider?: string;
	model?: string;
	responseModel?: string;
	usage?: AdvisorUsage;
};

type StreamFn = (context: { messages: Array<{ role: string; content: string }>; systemPrompt: string }, options: Record<string, unknown>) => {
	[Symbol.asyncIterator](): AsyncIterator<{ type: string; delta?: string }>;
	result: () => Promise<StreamReply>;
};

const resolveStreams = async (ctx, ref): Promise<StreamFn> => {
	const registry = ctx.modelRegistry;
	if (!registry) throw new Error("No model registry is available in this host, so no advisor model can be resolved here; run ask_advisor from a pi session, not a bare script.");
	const [provider, modelId] = splitModelRef(ref);
	const model = registry.find?.(provider, modelId);
	if (!model) throw new Error(`Advisor model not found: ${ref} — set "advisor" in ${advisorConfigPath()} to a model this host lists, or pick one with /advisor-models.`);
	if (typeof registry.streamSimple === "function") {
		return (context, options) => registry.streamSimple(model, context, options);
	}
	const auth = await registry.getApiKeyAndHeaders(model);
	if (!auth || auth.ok !== true) throw new Error(`${auth?.error ?? "no credentials returned"} for the advisor model ${ref} — run /login for ${provider}, or pick another advisor with /advisor-models.`);
	if (!auth.apiKey) throw new Error(`No API key for advisor model: ${ref} — run /login for ${provider}, or pick another advisor with /advisor-models.`);
	const compat = await import("@earendil-works/pi-ai/compat");
	return (context, options) =>
		compat.stream(model, context, {
			...options,
			apiKey: auth.apiKey,
			env: auth.env,
			headers: auth.headers,
		}) as unknown as ReturnType<StreamFn>;
};

const collectReply = async (events): Promise<{ text: string; reply: StreamReply }> => {
	let text = "";
	for await (const event of events) {
		if (event.type === "text_delta" && typeof event.delta === "string") text += event.delta;
	}
	const reply = await events.result();
	if (!text.trim() && Array.isArray(reply?.content)) {
		text = reply.content
			.filter((part) => part.type === "text" && typeof part.text === "string")
			.map((part) => part.text)
			.join("");
	}
	return { text, reply };
};

const advisorCall = (attempt: { ref: string; fellBack: boolean }, reply: StreamReply | undefined): AdvisorCall => {
	const [provider, modelId] = splitModelRef(attempt.ref);
	return {
		fellBack: attempt.fellBack,
		provider: reply?.provider ?? provider,
		model: reply?.responseModel ?? reply?.model ?? modelId,
		usage: reply?.usage,
	};
};

const recordUsageEntry = (pi: ExtensionAPI, call: AdvisorCall): void => {
	if (!call.usage || typeof pi.appendUsage !== "function") return;
	try {
		pi.appendUsage({
			kind: "advisor",
			provider: call.provider,
			model: call.model,
			usage: call.usage,
			...(call.fellBack ? { note: "fallback" } : {}),
		});
	} catch {
		return;
	}
};

export const recordAdvisorUsage = (pi: ExtensionAPI, calls: AdvisorCall[]): void => {
	for (const call of calls) recordUsageEntry(pi, call);
};

type ConsultInput = {
	messages: Array<{ role: "user"; content: string }>;
	systemPrompt: string;
};

export type ConsultOutcome = { text: string; advisor: string; fellBack: boolean; calls: AdvisorCall[] };

export const consult = async (ctx, input: ConsultInput): Promise<ConsultOutcome> => {
	const config = readAdvisorConfig();
	if (!config.advisor) throw new Error(`No advisor model configured. Set "advisor" in ${advisorConfigPath()}, or run /advisor-models to pick one.`);
	const reasoning = toReasoning(config.advisorEffort);
	const options = reasoning ? { reasoning } : {};
	const attempts = [
		{ ref: config.advisor, fellBack: false },
		...(config.advisorFallbackModel ? [{ ref: config.advisorFallbackModel, fellBack: true }] : []),
	];
	const failures: string[] = [];
	const calls: AdvisorCall[] = [];
	for (const attempt of attempts) {
		try {
			const stream = await resolveStreams(ctx, attempt.ref);
			const { text, reply } = await collectReply(stream({ messages: input.messages, systemPrompt: input.systemPrompt }, options));
			calls.push(advisorCall(attempt, reply));
			if (reply?.stopReason === "aborted") throw new Error("Advisor operation cancelled.");
			if (reply?.stopReason === "error") throw new Error(reply.errorMessage || "Advisor stream failed.");
			const advice = text.trim();
			if (!advice) throw new Error("Advisor returned no advice.");
			return { text: advice, advisor: attempt.ref, fellBack: attempt.fellBack, calls };
		} catch (error) {
			failures.push(`${attempt.ref}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	const failure = new Error(`${failures.join("; ")} — every advisor attempt failed; check "advisor" and "advisorFallbackModel" in ${advisorConfigPath()}, or run /advisor-models to pick a model this host can serve.`) as AdvisorConsultError;
	failure.advisorCalls = calls;
	throw failure;
};
