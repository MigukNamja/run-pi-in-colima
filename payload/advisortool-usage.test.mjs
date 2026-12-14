/**
 * ask_advisor's usage emission: the stream's terminal message becomes a
 * session usage entry (`kind: "advisor"`) carrying the model actually
 * served, one entry per attempt, the fallback attempt noted, the usage
 * of an attempt that failed, was cancelled or returned no advice still
 * recorded, nothing when the stream reports no usage, and a session
 * that refuses the entry never costing the advice.
 */

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { cleanup, freshAgentDir, stripSkip } from "./advisortool-helpers.mjs";
import { callTool, registered } from "./advisortool-drivers.mjs";
import { streamRegistry, toolContext } from "./advisortool-registries.mjs";

const usageOf = (counts) => ({
	input: counts.input,
	output: counts.output,
	cacheRead: counts.cacheRead,
	cacheWrite: counts.cacheWrite,
	totalTokens: counts.total,
	cost: { input: 0.001, output: 0.002, cacheRead: 0.003, cacheWrite: 0.004, total: 0.01 },
});

const PRIMARY_USAGE = usageOf({ input: 120, output: 340, cacheRead: 500, cacheWrite: 20, total: 980 });
const FALLBACK_USAGE = usageOf({ input: 80, output: 90, cacheRead: 10, cacheWrite: 0, total: 180 });

test("#1386 a consultation records the advisor's usage against the model that served it", { skip: stripSkip }, async () => {
	freshAgentDir({ advisor: "greenpt/deepseek-v4.1-flash-1017", advisorOutcomeLogging: true });
	const { tools, usage } = await registered();
	const registry = streamRegistry({
		usageByRef: { "greenpt/deepseek-v4.1-flash-1017": { usage: PRIMARY_USAGE, provider: "greenpt", model: "deepseek-v4.1-flash-1017", responseModel: "deepseek-v4.1-flash-1017-r2" } },
	});
	await callTool(tools[0], {}, toolContext({ modelRegistry: registry }));
	assert.deepEqual(usage, [
		{
			kind: "advisor",
			provider: "greenpt",
			model: "deepseek-v4.1-flash-1017-r2",
			usage: PRIMARY_USAGE,
		},
	]);
});

test("#1386 a fallback attempt records its own entry, noted as the fallback", { skip: stripSkip }, async () => {
	freshAgentDir();
	const { tools, usage } = await registered();
	const registry = streamRegistry({
		stopReasonByRef: { "greenpt/deepseek-v4.1-flash-1017": "error" },
		usageByRef: {
			"greenpt/deepseek-v4.1-flash-1017": { usage: PRIMARY_USAGE, provider: "greenpt", model: "deepseek-v4.1-flash-1017" },
			"tensorx/deepseek/deepseek-v4.1-flash-1017": { usage: FALLBACK_USAGE, provider: "tensorx", model: "deepseek/deepseek-v4.1-flash-1017" },
		},
	});
	const result = await callTool(tools[0], {}, toolContext({ modelRegistry: registry }));
	assert.match(result.content[0].text, /^Advisor \(tensorx\/deepseek\/deepseek-v4.1-flash-1017, fallback\)/);
	assert.deepEqual(
		usage.map((entry) => [entry.provider, entry.model, entry.usage, entry.note]),
		[
			["greenpt", "deepseek-v4.1-flash-1017", PRIMARY_USAGE, undefined],
			["tensorx", "deepseek/deepseek-v4.1-flash-1017", FALLBACK_USAGE, "fallback"],
		],
	);
});

test("#1386 a double failure still records the usage both attempts consumed", { skip: stripSkip }, async () => {
	freshAgentDir();
	const { tools, usage } = await registered();
	const registry = streamRegistry({
		stopReasonByRef: { "greenpt/deepseek-v4.1-flash-1017": "error", "tensorx/deepseek/deepseek-v4.1-flash-1017": "error" },
		usageByRef: {
			"greenpt/deepseek-v4.1-flash-1017": { usage: PRIMARY_USAGE, provider: "greenpt", model: "deepseek-v4.1-flash-1017" },
			"tensorx/deepseek/deepseek-v4.1-flash-1017": { usage: FALLBACK_USAGE, provider: "tensorx", model: "deepseek/deepseek-v4.1-flash-1017" },
		},
	});
	await assert.rejects(callTool(tools[0], {}, toolContext({ modelRegistry: registry })), /Advisor stream failed/);
	assert.equal(usage.length, 2);
	assert.deepEqual(usage.map((entry) => entry.usage), [PRIMARY_USAGE, FALLBACK_USAGE]);
});

test("#1386 a stream that reports no usage records nothing", { skip: stripSkip }, async () => {
	freshAgentDir();
	const { tools, usage } = await registered();
	const result = await callTool(tools[0], {}, toolContext({ modelRegistry: streamRegistry() }));
	assert.match(result.content[0].text, /^Advisor \(/);
	assert.deepEqual(usage, []);
});

test("#1386 a cancelled stream records what it consumed", { skip: stripSkip }, async () => {
	freshAgentDir({ advisor: "greenpt/deepseek-v4.1-flash-1017", advisorOutcomeLogging: true });
	const { tools, usage } = await registered();
	const registry = streamRegistry({
		stopReasonByRef: { "greenpt/deepseek-v4.1-flash-1017": "aborted" },
		usageByRef: { "greenpt/deepseek-v4.1-flash-1017": { usage: PRIMARY_USAGE, provider: "greenpt", model: "deepseek-v4.1-flash-1017" } },
	});
	await assert.rejects(callTool(tools[0], {}, toolContext({ modelRegistry: registry })), /Advisor operation cancelled/);
	assert.deepEqual(usage.map((entry) => [entry.kind, entry.usage]), [["advisor", PRIMARY_USAGE]]);
});

test("#1386 an attempt that returned no advice records what it consumed", { skip: stripSkip }, async () => {
	freshAgentDir({ advisor: "greenpt/deepseek-v4.1-flash-1017", advisorOutcomeLogging: true });
	const { tools, usage } = await registered();
	const registry = streamRegistry({
		byRef: { "greenpt/deepseek-v4.1-flash-1017": [] },
		usageByRef: { "greenpt/deepseek-v4.1-flash-1017": { usage: PRIMARY_USAGE, provider: "greenpt", model: "deepseek-v4.1-flash-1017" } },
	});
	await assert.rejects(callTool(tools[0], {}, toolContext({ modelRegistry: registry })), /Advisor returned no advice/);
	assert.deepEqual(usage.map((entry) => [entry.kind, entry.usage]), [["advisor", PRIMARY_USAGE]]);
});

test("#1386 a session that refuses the usage entry never costs the advice", { skip: stripSkip }, async () => {
	freshAgentDir();
	const refusals = [];
	const { tools } = await registered({
		appendUsage: (record) => {
			refusals.push(record);
			throw new Error("no session here");
		},
	});
	const registry = streamRegistry({
		usageByRef: { "greenpt/deepseek-v4.1-flash-1017": { usage: PRIMARY_USAGE, provider: "greenpt", model: "deepseek-v4.1-flash-1017" } },
	});
	const result = await callTool(tools[0], {}, toolContext({ modelRegistry: registry }));
	assert.match(result.content[0].text, /^Advisor \(greenpt\/deepseek-v4.1-flash-1017\)\n\nAdvice: the draft is sound\.$/);
	assert.equal(refusals.length, 1);
});

after(() => cleanup());
