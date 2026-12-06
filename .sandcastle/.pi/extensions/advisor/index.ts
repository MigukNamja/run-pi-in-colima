import { randomUUID } from "node:crypto";
import { Type } from "typebox";
import type { ExtensionAPI, ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { registerAdvisorModelsCommand } from "./commands.ts";
import {
	ADVISOR_SYSTEM,
	buildUserMessage,
	followUpUserMessage,
	type ConsultationParams,
} from "./context.ts";
import { consult, readAdvisorConfig, recordAdvisorUsage } from "./model.ts";
import { appendOutcome, describeLogPath } from "./outcomes.ts";
import { registerSessionStart } from "./session.ts";

type CachedConsultation = {
	messages: Array<{ role: "user"; content: string }>;
	expires: number;
	advice: string;
};

const FOLLOW_UP_TTL_MS = 5 * 60 * 1000;
const FOLLOW_UP_CACHE_MAX = 8;
const ADOPTIONS = ["followed", "not-followed", "unknown"] as const;
const VALIDATIONS = ["passed", "failed", "not-run", "unknown"] as const;
const GIT_LEVELS = ["none", "summary", "full"] as const;

const followUpCache = new Map<string, CachedConsultation>();

const cacheConsultation = (adviceId: string, messages: Array<{ role: "user"; content: string }>, advice: string) => {
	while (followUpCache.size >= FOLLOW_UP_CACHE_MAX) {
		const oldest = followUpCache.keys().next().value;
		if (oldest === undefined) break;
		followUpCache.delete(oldest);
	}
	followUpCache.set(adviceId, { messages, advice, expires: Date.now() + FOLLOW_UP_TTL_MS });
};

const pruneCache = () => {
	for (const [id, cached] of followUpCache) {
		if (cached.expires < Date.now()) followUpCache.delete(id);
	}
};

const asText = (text: string, details: unknown, isError = false) => ({
	content: [{ type: "text" as const, text }],
	details,
	...(isError ? { isError: true } : {}),
});

const advisorSection = (): string => {
	const config = readAdvisorConfig();
	const effort = config.advisorEffort ? ` (effort: ${config.advisorEffort})` : "";
	const logging = config.advisorOutcomeLogging === true ? "on" : "off";
	return [
		`- advisor model: ${config.advisor ?? "not configured"}${effort}`,
		`- outcome logging: ${logging}`,
		"- Policy: empty ask_advisor = general review; question focuses it; followUpTo continues one cached adviceId; draft is an untrusted claim. record_advisor_outcome logs the settled outcome.",
	].join("\n");
};

const advise = async (pi: ExtensionAPI, ctx: ExtensionToolContext, messages: Array<{ role: "user"; content: string }>) => {
	try {
		const outcome = await consult(ctx, { messages, systemPrompt: ADVISOR_SYSTEM });
		recordAdvisorUsage(pi, outcome.calls);
		return outcome;
	} catch (error) {
		recordAdvisorUsage(pi, error?.advisorCalls ?? []);
		throw error;
	}
};

const askAdvisorTool = (pi: ExtensionAPI) => ({
	name: "ask_advisor",
	label: "Ask Advisor",
	description:
		"Second opinion from the Advisor model. Empty object = general review; conversation and git state are supplied. draft is an untrusted claim, not evidence. question focuses the ask. followUpTo continues one cached consultation by adviceId: pass a new question, nothing else.",
	promptSnippet: "Second opinion from the Advisor model",
	parameters: Type.Object({
		draft: Type.Optional(Type.String({ description: "Untrusted draft; claims are not evidence." })),
		question: Type.Optional(Type.String({ description: "Specific question; omit for a general review." })),
		followUpTo: Type.Optional(Type.String({ description: "adviceId from this session; add a new question, nothing else." })),
		gitContext: Type.Optional(
			Type.String({
				enum: [...GIT_LEVELS],
				description: "none, summary (changed files), or full (patch). Default summary.",
			}),
		),
	}),
	execute: async (toolCallId: string, params: ConsultationParams, _signal: AbortSignal | undefined, _onUpdate: unknown, ctx: ExtensionToolContext) => {
		pruneCache();
		if (params.followUpTo !== undefined && (params.draft !== undefined || params.gitContext !== undefined)) {
			return asText("followUpTo takes only a new question; do not combine it with draft or gitContext.", { adviceId: params.followUpTo }, true);
		}
		if (params.followUpTo !== undefined) {
			const cached = followUpCache.get(params.followUpTo);
			if (!cached) {
				return asText(`Unknown or expired adviceId: ${params.followUpTo}. Consult again with ask_advisor.`, { adviceId: params.followUpTo }, true);
			}
			if (!params.question?.trim()) {
				return asText("followUpTo requires a non-empty question.", { adviceId: params.followUpTo }, true);
			}
			const messages = [{ role: "user" as const, content: followUpUserMessage(cached.messages[0].content, params.question) }];
			const { text, advisor, fellBack } = await advise(pi, ctx, messages);
			cacheConsultation(params.followUpTo, messages, text);
			const prefix = fellBack ? `Advisor (${advisor}, fallback)` : `Advisor (${advisor})`;
			return asText(`${prefix}\n\n${text}`, { adviceId: params.followUpTo, advisor, followUp: true });
		}
		const userMessage = buildUserMessage(ctx, params);
		const messages = [{ role: "user" as const, content: userMessage }];
		const { text, advisor, fellBack } = await advise(pi, ctx, messages);
		const adviceId = randomUUID();
		cacheConsultation(adviceId, messages, text);
		const prefix = fellBack ? `Advisor (${advisor}, fallback)` : `Advisor (${advisor})`;
		return asText(`${prefix}\n\n${text}`, { adviceId, advisor, followUp: false });
	},
});

const recordOutcomeTool = () => ({
	name: "record_advisor_outcome",
	label: "Record Advisor Outcome",
	description: "Log the settled outcome for one adviceId from ask_advisor.",
	parameters: Type.Object({
		adviceId: Type.String({ description: "adviceId from ask_advisor." }),
		adoption: Type.String({ enum: [...ADOPTIONS], description: "Followed the advice?" }),
		validationStatus: Type.String({ enum: [...VALIDATIONS], description: "Post-advice validation result." }),
	}),
	execute: async (toolCallId: string, params: { adviceId: string; adoption: string; validationStatus: string }, _signal: AbortSignal | undefined, _onUpdate: unknown, _ctx: ExtensionToolContext) => {
		const config = readAdvisorConfig();
		if (config.advisorOutcomeLogging !== true) {
			return asText("Advisor outcome logging is disabled (advisor.json).", { recorded: false });
		}
		if (!ADOPTIONS.includes(params.adoption as (typeof ADOPTIONS)[number])) {
			return asText(`adoption must be one of: ${ADOPTIONS.join(", ")}.`, { recorded: false }, true);
		}
		if (!VALIDATIONS.includes(params.validationStatus as (typeof VALIDATIONS)[number])) {
			return asText(`validationStatus must be one of: ${VALIDATIONS.join(", ")}.`, { recorded: false }, true);
		}
		const cached = followUpCache.get(params.adviceId);
		if (!cached) {
			return asText("Unknown, already recorded, or expired adviceId.", { recorded: false }, true);
		}
		followUpCache.delete(params.adviceId);
		const path = appendOutcome({
			adoption: params.adoption,
			validationStatus: params.validationStatus,
			advice: cached.advice,
			trigger: "executor-requested",
		});
		return asText(`Outcome recorded to ${describeLogPath(path)}.`, {
			recorded: true,
			logPath: path,
			adviceId: params.adviceId,
			adoption: params.adoption,
			validationStatus: params.validationStatus,
		});
	},
});

export default function (pi: ExtensionAPI) {
	pi.registerTool(askAdvisorTool(pi));
	pi.registerTool(recordOutcomeTool());
	registerAdvisorModelsCommand(pi);
	registerSessionStart(pi);
	pi.on("before_agent_start", (event) => {
		const sections = (event as { systemPromptOptions?: { sections?: Record<string, string> } }).systemPromptOptions?.sections;
		if (!sections) return;
		delete sections.advisor_invocation_settings;
		if (typeof pi.getActiveTools === "function" && pi.getActiveTools().includes("ask_advisor")) {
			sections.advisor_invocation_settings = advisorSection();
		}
	});
}
