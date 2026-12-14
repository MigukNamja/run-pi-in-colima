/**
 * /advisor-models' guardrails: a keyless Executor is saved but not
 * switched (the warning leads, never a success line), an unresolvable
 * ref warns the same way, cancelling any prompt writes nothing, non-UI
 * sessions no-op, an empty registry refuses before any prompt, and
 * without a .sandcastle session dir only the live copy is written — and
 * the notification says so.
 */

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { box, cleanup, freshAgentDir, fullConfig, stripSkip } from "./advisortool-helpers.mjs";
import { commandContext, registered, runCommand } from "./advisortool-drivers.mjs";
import { DEFAULT_EFFORT, FOLLOW, NO_FALLBACK, listRegistry } from "./advisortool-registries.mjs";

test("#595 an Executor with no credentials is saved but not switched; the notification names both and never reads as success", { skip: stripSkip }, async () => {
	const agentDir = freshAgentDir();
	const { commands, calls } = await registered({ setModelOk: false });
	const ui = commandContext({ picks: ["greenpt/glm-5.3-flash", DEFAULT_EFFORT, "greenpt/kimi-k3", "high", NO_FALLBACK] });
	await runCommand(commands, ui.ctx);
	assert.deepEqual(calls.models, []);
	assert.deepEqual(calls.thinking, []);
	assert.deepEqual(calls.tools, [["ask_advisor", "record_advisor_outcome"]]);
	assert.equal(JSON.parse(readFileSync(join(agentDir, "advisor.json"), "utf8")).executor, "greenpt/glm-5.3-flash");
	assert.match(ui.notifications[0].message, /the Executor was not switched — no API key for greenpt\/glm-5\.3-flash/);
	assert.equal(ui.notifications[0].type, "warning", "a failed switch must not read as success (#616)");
	assert.match(ui.notifications[0].message, /^the Executor was not switched/, "the failure leads the message (#616)");
	assert.match(ui.notifications[0].message, /this session keeps its current model/);
	assert.match(ui.notifications[0].message, /The pick is still saved to .*advisor\.json/);
	assert.ok(!ui.notifications[0].message.includes("Saved Executor + Advisor configurations"), "the success line never leads a failed switch (#616)");

	const unresolvable = commandContext({
		registry: { ...listRegistry(), find: () => undefined },
		picks: ["greenpt/gone", DEFAULT_EFFORT, "greenpt/kimi-k3", "high", NO_FALLBACK],
	});
	await runCommand(commands, unresolvable.ctx);
	assert.equal(unresolvable.notifications[0].type, "warning");
	assert.match(unresolvable.notifications[0].message, /^the Executor was not switched — model greenpt\/gone is not in the registry/);
	assert.equal(JSON.parse(readFileSync(join(agentDir, "advisor.json"), "utf8")).executor, "greenpt/gone", "the files may keep the pick when the switch fails (#616)");
});

test("#595 cancelling any prompt writes nothing", { skip: stripSkip }, async () => {
	const agentDir = freshAgentDir({ ...fullConfig, executor: "greenpt/glm-5.3-flash", executorEffort: "medium" });
	const before = readFileSync(join(agentDir, "advisor.json"), "utf8");
	const { commands } = await registered();
	const flows = [
		[undefined],
		["greenpt/kimi-k3", undefined],
		[FOLLOW, "greenpt/kimi-k3", undefined],
		["greenpt/glm-5.3-flash", "✓ medium", "greenpt/kimi-k3", undefined],
		["greenpt/glm-5.3-flash", "✓ medium", "greenpt/kimi-k3", "high", undefined],
	];
	for (const picks of flows) {
		const ui = commandContext({ picks });
		await runCommand(commands, ui.ctx);
		assert.equal(ui.notifications.length, 0);
	}
	assert.equal(readFileSync(join(agentDir, "advisor.json"), "utf8"), before);
});

test("#595 non-UI sessions no-op and an empty registry refuses before any prompt", { skip: stripSkip }, async () => {
	const agentDir = freshAgentDir();
	const before = readFileSync(join(agentDir, "advisor.json"), "utf8");
	const { commands } = await registered();

	const headless = commandContext({ hasUI: false });
	await runCommand(commands, headless.ctx);
	assert.equal(headless.prompts.length, 0);
	assert.equal(headless.notifications.length, 0);

	const empty = commandContext({ registry: listRegistry([]) });
	await runCommand(commands, empty.ctx);
	assert.equal(empty.prompts.length, 0);
	assert.deepEqual(empty.notifications, [{ message: "No selectable models are available. Configure a provider with /login or models.json, then retry.", type: "error" }]);
	assert.equal(readFileSync(join(agentDir, "advisor.json"), "utf8"), before);
});

test("#595 without a .sandcastle session dir the command writes the live copy only and says so", { skip: stripSkip }, async () => {
	try {
		const agentDir = freshAgentDir();
		delete process.env.PI_CODING_AGENT_SESSION_DIR;
		const { commands } = await registered();
		const ui = commandContext({ picks: [FOLLOW, "greenpt/deepseek-v4.1-flash-1017", "high", NO_FALLBACK] });
		await runCommand(commands, ui.ctx);
		assert.equal(ui.prompts[0].options[0], FOLLOW, "with no Executor configured, (follow the session model) stays the default");
		assert.match(readFileSync(join(agentDir, "advisor.json"), "utf8"), /deepseek-v4\.1-flash-1017/);
		assert.match(ui.notifications[0].message, /no workspace session dir/);

		process.env.PI_CODING_AGENT_SESSION_DIR = join(box, "not-sandcastle", "pi-sessions");
		const ui2 = commandContext({ picks: [FOLLOW, "greenpt/deepseek-v4.1-flash-1017", "high", NO_FALLBACK] });
		await runCommand(commands, ui2.ctx);
		assert.match(ui2.notifications[0].message, /no workspace session dir/);
	} finally {
		delete process.env.PI_CODING_AGENT_SESSION_DIR;
	}
});

after(() => cleanup());

