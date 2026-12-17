/**
 * Stream and model-registry fakes for the advisortool family: fakeEvents
 * (the async text-delta stream), streamRegistry (a pi modelRegistry with
 * streamSimple — the fast path), compatRegistry (no streamSimple — the
 * pi-ai compat path), listRegistry over the REFS list, the picker
 * constants, and toolContext (the session transcript a consultation
 * rides on).
 */

import { join } from "node:path";
import assert from "node:assert/strict";
import { box } from "./advisortool-helpers.mjs";

export const fakeEvents = (deltas, { stopReason = "stop", errorMessage, usage, provider, model, responseModel } = {}) => {
	assert(Array.isArray(deltas), `fakeEvents was handed ${JSON.stringify(deltas)} as the streamed text, and next() reads it by index while result() maps it into the reply — a non-array answers every position with undefined and the extension assembles a reply of nothing`);
	assert(deltas.every((text) => typeof text === "string"), `fakeEvents was handed ${JSON.stringify(deltas.filter((text) => typeof text !== "string"))} as streamed text, and the extension concatenates the deltas into its advice — a non-string lands in the reply as the test's own mismatch rather than as a broken fake`);
	let index = 0;
	const iterable = {
		async next() {
			if (index < deltas.length) {
				const chunk = { type: "text_delta", delta: deltas[index++] };
				assert(chunk.type === "text_delta" && typeof chunk.delta === "string", `the fake stream handed out ${JSON.stringify(chunk)} where the consumer reads a text delta, and a delta of another shape is concatenated as undefined — the advice the test asserts on loses its tail`);
				return { value: chunk, done: false };
			}
			assert(index === deltas.length, `the fake stream ended at ${index} of ${deltas.length} deltas, and the consumer stops when it says done — a stream that ends early drops the rest of the advice it was handed`);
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
	assert(Array.isArray(failRefs), `streamRegistry was handed ${JSON.stringify(failRefs)} as the refs that must fail, and streamSimple calls includes() on it — a non-array throws a TypeError at the first stream instead of the scripted failure the test is about`);
	assert(typeof byRef === "object" && byRef !== null, `streamRegistry was handed ${JSON.stringify(byRef)} as the per-ref streamed text, and streamSimple indexes it by provider/model — a non-array or a null reads as no scripted reply, so the fake answers with its default advice and the test measures the wrong text`);
	const streams = [];
	const registry = {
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
	assert.equal(typeof registry.streamSimple, "function", "the extension's model calls reach streamSimple through the registry object, and no static call site references it, so the stub surface is asserted here and a dropped method fails at registration instead of mid-stream");
	return registry;
};

export const compatRegistry = () => {
	const calls = [];
	const registry = {
		calls,
		find: (provider, modelId) => ({ provider, modelId }),
		getApiKeyAndHeaders: async (model) => {
			if (model.provider === "noauth") return { ok: false, error: "no credentials for noauth" };
			return { ok: true, apiKey: "test-key", env: {}, headers: { "x-test": "1" } };
		},
	};
	assert(typeof registry.find === "function", `the compat registry has no find, and the extension resolves the model to consult through it before it takes the compat path — the call then fails on undefined instead of on the credentials under test`);
	assert(typeof registry.getApiKeyAndHeaders === "function", `the compat registry has no getApiKeyAndHeaders, and the compat path needs resolved credentials — without it the call rejects with a TypeError instead of the refusal the test asserts on`);
	return registry;
};

export const toolContext = (overrides = {}) => {
	assert(typeof overrides === "object" && overrides !== null, `toolContext was handed ${JSON.stringify(overrides)} as the overrides for the session transcript, and each field is read off it with ?? — a non-object falls back silently and the test measures the default transcript it meant to replace`);
	const context = {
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
	};
	assert(typeof context.sessionManager?.getBranch === "function", `toolContext built a session whose transcript is read through getBranch, and the extension walks it to find what was asked — a session without that call fails inside the extension, away from the fake`);
	assert(typeof context.modelRegistry === "object" && context.modelRegistry !== null, `toolContext handed the extension ${JSON.stringify(context.modelRegistry)} as the model registry, and the advisor streams through it — a null registry is a TypeError at the first stream rather than the behaviour under test`);
	return context;
};

export const FOLLOW = "(follow the session model)";

export const NO_FALLBACK = "(no fallback)";

export const DEFAULT_EFFORT = "Default (Model Default)";

export const REFS = ["greenpt/deepseek-v4.1-flash-1017", "greenpt/glm-5.3-flash", "greenpt/kimi-k3", "tensorx/deepseek/deepseek-v4.1-flash-1017"];

export const listRegistry = (refs = REFS) => {
	assert(Array.isArray(refs) && refs.every((ref) => typeof ref === "string" && ref.includes("/")), `listRegistry was handed ${JSON.stringify(refs.filter((ref) => typeof ref !== "string" || !ref.includes("/")))} among the refs the picker lists, and getAvailable cuts each at its first slash into provider and id — a ref without one lists a model with no id, which the command cannot select`);
	const registry = {
		find: (provider, modelId) => ({ provider, modelId }),
		streamSimple: () => fakeEvents(["unused"]),
		getAvailable: () =>
			refs.map((ref) => {
				const cut = ref.indexOf("/");
				return { provider: ref.slice(0, cut), id: ref.slice(cut + 1) };
			}),
	};
	assert.equal(typeof registry.streamSimple, "function", "the extension's model calls reach streamSimple through the registry object, and no static call site references it, so the stub surface is asserted here and a dropped method fails at registration instead of mid-stream");
	assert(registry.getAvailable().length === refs.length, `listRegistry lists ${registry.getAvailable().length} available models for ${refs.length} refs, and the picker counts the command's list straight off getAvailable — a dropped ref makes the picker answer for a model the test never offered`);
	return registry;
};

