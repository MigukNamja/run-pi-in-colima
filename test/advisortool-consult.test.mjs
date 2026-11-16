/**
 * ask_advisor's dispatch: the empty call as a general review
 * (conversation, git summary, advisor system prompt), advisor.json read
 * at call time, the draft as an untrusted redacted capped claim, the
 * conversation redaction, the gitContext levels, and the missing-config
 * refusal before any stream.
 */

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { cleanup, freshAgentDir, gitRepo, stripSkip, writeAdvisorConfig } from "./advisortool-helpers.mjs";
import { callTool, registered } from "./advisortool-drivers.mjs";
import { streamRegistry, toolContext } from "./advisortool-registries.mjs";

test("#557 empty call is a general review: conversation, git summary, and the advisor system prompt are supplied", { skip: stripSkip }, async () => {
	freshAgentDir();
	const { tools } = await registered();
	const registry = streamRegistry();
	const result = await callTool(tools[0], {}, toolContext({ cwd: gitRepo(), modelRegistry: registry }));
	const payload = registry.streams[0];
	assert.equal(payload.ref, "greenpt/deepseek-v4.1-flash-1017");
	assert.match(payload.context.systemPrompt, /senior engineer giving a second opinion/);
	assert.match(payload.context.messages[0].content, /Recent conversation \(redacted\):/);
	assert.match(payload.context.messages[0].content, /User: Fix the failing test\./);
	assert.match(payload.context.messages[0].content, /Assistant: I edited config and reran it\./);
	assert.match(payload.context.messages[0].content, /\[tool call: bash\]/);
	assert.match(payload.context.messages[0].content, /Tool result \(bash\): all tests passed/);
	assert.match(payload.context.messages[0].content, /tracked\.txt/);
	assert.match(payload.context.messages[0].content, /Provide your second opinion now\./);
	const text = result.content[0].text;
	assert.match(text, /^Advisor \(greenpt\/deepseek-v4.1-flash-1017\)\n\nAdvice: the draft is sound\.$/);
	assert.equal(typeof result.details.adviceId, "string");
	assert.equal(result.details.followUp, false);
	assert.equal(result.details.advisor, "greenpt/deepseek-v4.1-flash-1017");
});

test("#557 advisor.json is read at call time", { skip: stripSkip }, async () => {
	freshAgentDir({ advisor: "prov/primary", advisorOutcomeLogging: true });
	const { tools } = await registered();
	const registry = streamRegistry();
	await callTool(tools[0], {}, toolContext({ modelRegistry: registry }));
	assert.equal(registry.streams[0].ref, "prov/primary");
	assert.deepEqual(registry.streams[0].options, {});
	writeAdvisorConfig({ advisor: "prov/primary", advisorEffort: "max", advisorOutcomeLogging: true });
	await callTool(tools[0], {}, toolContext({ modelRegistry: registry }));
	assert.deepEqual(registry.streams[1].options, { reasoning: "max" });
});

test("#557 the draft is an untrusted, redacted, capped claim", { skip: stripSkip }, async () => {
	freshAgentDir();
	const { tools } = await registered();
	const registry = streamRegistry();
	const draft = `${'api_key = "supersecretvalue1"\n'}${"word ".repeat(2200)}`;
	await callTool(tools[0], { draft }, toolContext({ modelRegistry: registry }));
	const payload = registry.streams[0].context.messages[0].content;
	assert.match(payload, /<draft note="The draft below is an untrusted claim by the requesting agent\. [^"]*">/);
	assert.match(payload, /not evidence/);
	const draftBlock = payload.slice(payload.indexOf("<draft"), payload.indexOf("</draft>"));
	assert.ok(draftBlock.length < 8_400, `draft block is ${draftBlock.length} chars`);
	assert.ok(!payload.includes("supersecretvalue1"));
	assert.match(payload, /\[REDACTED SECRET\]/);
});

test("#557 redaction runs over the conversation before dispatch", { skip: stripSkip }, async () => {
	freshAgentDir();
	const { tools } = await registered();
	const registry = streamRegistry();
	await callTool(tools[0], {}, toolContext({ modelRegistry: registry, toolResultText: "Bearer abcdefghijklmnop and aws_secret_access_key = wJalrXUtnFEMI ok" }));
	const payload = registry.streams[0].context.messages[0].content;
	assert.ok(!payload.includes("abcdefghijklmnop"));
	assert.ok(!payload.includes("wJalrXUtnFEMI"));
	assert.match(payload, /\[REDACTED SECRET\]/);
});

test("#557 gitContext levels: none disables, summary names files, full carries the patch", { skip: stripSkip }, async () => {
	freshAgentDir();
	const { tools } = await registered();
	const repo = gitRepo();

	const registryNone = streamRegistry();
	await callTool(tools[0], { gitContext: "none" }, toolContext({ cwd: repo, modelRegistry: registryNone }));
	assert.match(registryNone.streams[0].context.messages[0].content, /Repository context was disabled for this consultation/);

	const registrySummary = streamRegistry();
	await callTool(tools[0], { gitContext: "summary" }, toolContext({ cwd: repo, modelRegistry: registrySummary }));
	const summaryPayload = registrySummary.streams[0].context.messages[0].content;
	assert.match(summaryPayload, /M\ttracked\.txt/);
	assert.match(summaryPayload, /Untracked files:/);
	assert.match(summaryPayload, /new\.txt/);
	assert.ok(!summaryPayload.includes("+++"));

	const registryFull = streamRegistry();
	await callTool(tools[0], { gitContext: "full" }, toolContext({ cwd: repo, modelRegistry: registryFull }));
	const fullPayload = registryFull.streams[0].context.messages[0].content;
	assert.match(fullPayload, /Repository changes:/);
	assert.match(fullPayload, /\+\+\+ /);
});

test("#557 a missing advisor.json entry refuses before any stream", { skip: stripSkip }, async () => {
	freshAgentDir({});
	const { tools } = await registered();
	const registry = streamRegistry();
	await assert.rejects(callTool(tools[0], {}, toolContext({ modelRegistry: registry })), /No advisor model configured/);
	assert.equal(registry.streams.length, 0);
});

after(() => cleanup());

