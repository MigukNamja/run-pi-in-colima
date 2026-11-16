/**
 * The follow-up cache and the dispatch paths around it: followUpTo
 * reusing the cached payload and refusing unknown or malformed calls,
 * independent adviceIds across consultations, the fallback ref's one
 * retry (double failure naming both), and the compat stream path with
 * resolved credentials.
 */

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { box, cleanup, freshAgentDir, stripSkip } from "./advisortool-helpers.mjs";
import { callTool, registered } from "./advisortool-drivers.mjs";
import { compatRegistry, fakeEvents, streamRegistry, toolContext } from "./advisortool-registries.mjs";

test("#557 followUpTo reuses the cached payload and refuses unknown or malformed calls", { skip: stripSkip }, async () => {
	freshAgentDir();
	const { tools } = await registered();
	const registry = streamRegistry();
	const first = await callTool(tools[0], { gitContext: "none" }, toolContext({ modelRegistry: registry }));
	const adviceId = first.details.adviceId;

	const second = await callTool(tools[0], { followUpTo: adviceId, question: "What about the export path?" }, toolContext({ modelRegistry: registry }));
	const followPayload = registry.streams[1].context.messages[0].content;
	assert.match(followPayload, /Recent conversation \(redacted\):/);
	assert.match(followPayload, /Repository context was disabled for this consultation/);
	assert.ok(!followPayload.includes("tracked.txt"), "the follow-up must not rebuild git context");
	assert.match(followPayload, /Follow-up question: What about the export path\?$/);
	assert.equal(second.details.adviceId, adviceId);
	assert.equal(second.details.followUp, true);

	const unknown = await callTool(tools[0], { followUpTo: "not-a-real-id", question: "hello?" }, toolContext({ modelRegistry: registry }));
	assert.equal(unknown.isError, true);
	assert.match(unknown.content[0].text, /Unknown or expired adviceId/);

	const malformed = await callTool(tools[0], { followUpTo: adviceId, question: "again", draft: "x" }, toolContext({ modelRegistry: registry }));
	assert.equal(malformed.isError, true);
	assert.match(malformed.content[0].text, /takes only a new question/);

	const noQuestion = await callTool(tools[0], { followUpTo: adviceId }, toolContext({ modelRegistry: registry }));
	assert.equal(noQuestion.isError, true);
	assert.match(noQuestion.content[0].text, /requires a non-empty question/);
});

test("#557 several consultations keep independent adviceIds in the follow-up cache", { skip: stripSkip }, async () => {
	freshAgentDir();
	const { tools } = await registered();
	const registry = streamRegistry();
	const first = await callTool(tools[0], {}, toolContext({ modelRegistry: registry }));
	const second = await callTool(tools[0], {}, toolContext({ modelRegistry: registry }));
	assert.notEqual(first.details.adviceId, second.details.adviceId);
	const followSecond = await callTool(tools[0], { followUpTo: second.details.adviceId, question: "drill" }, toolContext({ modelRegistry: registry }));
	assert.equal(followSecond.details.followUp, true);
	const followFirst = await callTool(tools[0], { followUpTo: first.details.adviceId, question: "drill" }, toolContext({ modelRegistry: registry }));
	assert.equal(followFirst.details.followUp, true);
});

test("#557 model fallback: the fallback ref runs one retry, and double failure names both", { skip: stripSkip }, async () => {
	freshAgentDir({ advisor: "prov/primary", advisorFallbackModel: "prov/fallback", advisorOutcomeLogging: true });
	const { tools } = await registered();

	const registry = streamRegistry({ failRefs: ["prov/primary"] });
	const result = await callTool(tools[0], {}, toolContext({ modelRegistry: registry }));
	assert.deepEqual(registry.streams.map((stream) => stream.ref), ["prov/primary", "prov/fallback"]);
	assert.equal(result.details.advisor, "prov/fallback");
	assert.match(result.content[0].text, /^Advisor \(prov\/fallback, fallback\)\n\n/);

	const registryBoth = streamRegistry({ failRefs: ["prov/primary", "prov/fallback"] });
	await assert.rejects(
		callTool(tools[0], {}, toolContext({ modelRegistry: registryBoth })),
		/prov\/primary: stream prov\/primary exploded; prov\/fallback: stream prov\/fallback exploded/,
	);
});

test("#557 when the registry has no streamSimple the compat stream path runs with resolved credentials", { skip: stripSkip }, async () => {
	freshAgentDir({ advisor: "greenpt/deepseek-v4.1-flash-1017", advisorOutcomeLogging: true });
	const { tools } = await registered();
	globalThis.__ADVISOR_COMPAT_STREAM = (_model, _context, _options) => fakeEvents(["compat advice"]);
	try {
		const registry = compatRegistry();
		const result = await callTool(tools[0], {}, toolContext({ modelRegistry: registry }));
		const compat = await import(pathToFileURL(join(box, "node_modules", "@earendil-works", "pi-ai", "compat.mjs")).href);
		assert.equal(compat.compatCalls.length, 1);
		assert.equal(compat.compatCalls[0].model.provider, "greenpt");
		assert.equal(compat.compatCalls[0].options.apiKey, "test-key");
		assert.equal(compat.compatCalls[0].options.headers["x-test"], "1");
		assert.match(result.content[0].text, /compat advice/);
		assert.equal(result.details.advisor, "greenpt/deepseek-v4.1-flash-1017");

		const refusing = compatRegistry();
		refusing.getApiKeyAndHeaders = async () => ({ ok: false, error: "no credentials" });
		await assert.rejects(callTool(tools[0], {}, toolContext({ modelRegistry: refusing })), /no credentials/);
	} finally {
		delete globalThis.__ADVISOR_COMPAT_STREAM;
	}
});

after(() => cleanup());

