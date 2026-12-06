/**
 * Stream and model-registry fakes for the advisortool family: fakeEvents
 * (the async text-delta stream), streamRegistry (a pi modelRegistry with
 * streamSimple — the fast path), compatRegistry (no streamSimple — the
 * pi-ai compat path), listRegistry over the REFS list, the picker
 * constants, and toolContext (the session transcript a consultation
 * rides on).
 */

import { join } from "node:path";
import { box } from "./advisortool-helpers.mjs";

export const fakeEvents = (deltas, { stopReason = "stop", errorMessage, usage, provider, model, responseModel } = {}) => {
	let index = 0;
	const iterable = {
		async next() {
			if (index < deltas.length) return { value: { type: "text_delta", delta: deltas[index++] }, done: false };
			return { value: undefined, done: true };
		},
		[Symbol.asyncIterator]() {
			return iterable;
		},
		result: async () => {
			const reply = { stopReason, errorMessage, content: deltas.map((text) => ({ type: "text", text })) };
			if (usage !== undefined) Object.assign(reply, { usage, provider, model, responseModel });
			return reply;
		},
	};
	return iterable;
};

export const streamRegistry = ({ failRefs = [], byRef = {}, usageByRef = {}, stopReasonByRef = {} } = {}) => {
	const streams = [];
	return {
		streams,
		find: (provider, modelId) => ({ provider, modelId }),
		streamSimple: (model, context, options) => {
			const ref = `${model.provider}/${model.modelId}`;
			streams.push({ ref, context, options });
			if (failRefs.includes(ref)) throw new Error(`stream ${ref} exploded`);
			return fakeEvents(byRef[ref] ?? ["Advice: the draft is sound."], {
				...usageByRef[ref],
				stopReason: stopReasonByRef[ref] ?? "stop",
			});
		},
	};
};

export const compatRegistry = () => {
	const calls = [];
	return {
		calls,
		find: (provider, modelId) => ({ provider, modelId }),
		getApiKeyAndHeaders: async (model) => {
			if (model.provider === "noauth") return { ok: false, error: "no credentials for noauth" };
			return { ok: true, apiKey: "test-key", env: {}, headers: { "x-test": "1" } };
		},
	};
};

export const toolContext = (overrides = {}) => ({
	cwd: overrides.cwd ?? join(box, "repo"),
	sessionManager:
		overrides.sessionManager ??
		{
			getBranch: () => [
				{ type: "message", message: { role: "user", content: [{ type: "text", text: "Fix the failing test." }] } },
				{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "I edited config and reran it." }, { type: "toolCall", id: "t1", name: "bash", arguments: {} }] } },
				{ type: "message", message: { role: "toolResult", toolName: "bash", content: [{ type: "text", text: overrides.toolResultText ?? "all tests passed" }] } },
			],
		},
	modelRegistry: overrides.modelRegistry ?? streamRegistry(),
});

export const FOLLOW = "(follow the session model)";

export const NO_FALLBACK = "(no fallback)";

export const DEFAULT_EFFORT = "Default (Model Default)";

export const REFS = ["greenpt/deepseek-v4.1-flash-1017", "greenpt/glm-5.3-flash", "greenpt/kimi-k3", "tensorx/deepseek/deepseek-v4.1-flash-1017"];

export const listRegistry = (refs = REFS) => ({
	find: (provider, modelId) => ({ provider, modelId }),
	streamSimple: () => fakeEvents(["unused"]),
	getAvailable: () =>
		refs.map((ref) => {
			const cut = ref.indexOf("/");
			return { provider: ref.slice(0, cut), id: ref.slice(cut + 1) };
		}),
});

