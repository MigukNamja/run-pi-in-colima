/**
 * The session model is the user's (#fix): session_start only turns the
 * advisor tools on — a /new keeps the default model, an Executor key
 * never force-switches the session, and resume/fork are untouched.
 * The Executor governs ask_advisor only; the deliberate switch lives in
 * /advisor-models.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { box, cleanup, freshAgentDir, fullConfig, stripSkip } from "./advisortool-helpers.mjs";
import { commandContext, registered, runCommand, runSessionStart } from "./advisortool-drivers.mjs";
import { DEFAULT_EFFORT, NO_FALLBACK } from "./advisortool-registries.mjs";

const settingsOf = (agentDir) => JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8"));

test("a deliberate Executor pick also becomes the main model: settings.json gains defaultProvider/defaultModel and the effort", { skip: stripSkip }, async () => {
	const agentDir = freshAgentDir({ ...fullConfig });
	writeFileSync(
		join(agentDir, "settings.json"),
		JSON.stringify({ $schema: "https://pi.dev/schemas/settings.schema.json", outputPad: 0, modelThinkingLevels: { "greenpt/other": "high" } }, null, 2),
	);
	const { commands } = await registered();
	const ui = commandContext({ picks: ["greenpt/glm-5.3-flash", "medium", "greenpt/kimi-k3", DEFAULT_EFFORT, NO_FALLBACK] });
	await runCommand(commands, ui.ctx);
	const settings = settingsOf(agentDir);
	assert.equal(settings.defaultProvider, "greenpt", "the pick becomes the default provider");
	assert.equal(settings.defaultModel, "glm-5.3-flash", "the pick becomes the default model");
	assert.equal(settings.modelThinkingLevels["greenpt/glm-5.3-flash"], "medium", "the effort rides along as the per-model level");
	assert.equal(settings.modelThinkingLevels["greenpt/other"], "high", "unrelated per-model levels survive");
	assert.equal(settings.outputPad, 0, "unrelated settings survive");
	assert.match(ui.notifications[0].message, /the main model is now greenpt\/glm-5\.3-flash \(settings\.json\), thinking: medium/);
});

test("a failed switch never touches settings.json; follow-session leaves the main model alone", { skip: stripSkip }, async () => {
	const agentDir = freshAgentDir({ ...fullConfig });
	writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ defaultProvider: "greenpt", defaultModel: "kimi-k3" }, null, 2));
	const before = readFileSync(join(agentDir, "settings.json"), "utf8");

	const denied = await registered({ setModelOk: false });
	const denyUi = commandContext({ picks: ["greenpt/glm-5.3-flash", DEFAULT_EFFORT, "greenpt/kimi-k3", DEFAULT_EFFORT, NO_FALLBACK] });
	await runCommand(denied.commands, denyUi.ctx);
	assert.equal(readFileSync(join(agentDir, "settings.json"), "utf8"), before, "a failed switch leaves settings.json untouched");

	const follow = await registered();
	const followUi = commandContext({ picks: ["(follow the session model)", "greenpt/kimi-k3", DEFAULT_EFFORT, NO_FALLBACK] });
	await runCommand(follow.commands, followUi.ctx);
	assert.equal(readFileSync(join(agentDir, "settings.json"), "utf8"), before, "follow-session leaves the main model alone");
});

test("a new session keeps its model; the session_start hook only turns the advisor tools on", { skip: stripSkip }, async () => {
	freshAgentDir({ ...fullConfig, executor: "greenpt/glm-5.3-flash", executorEffort: "medium" });
	for (const reason of ["startup", "new", "reload", "resume", "fork"]) {
		const { events, calls } = await registered();
		const ui = commandContext({ model: { provider: "greenpt", id: "deepseek-v4.1-flash-1017" } });
		await runSessionStart(events, ui.ctx, reason);
		assert.deepEqual(calls.models, [], `${reason}: the session model is never force-switched`);
		assert.deepEqual(calls.thinking, [], `${reason}: the thinking level is never touched`);
		assert.deepEqual(calls.tools, [["ask_advisor", "record_advisor_outcome"]], `${reason}: the advisor tools are on`);
		assert.deepEqual(ui.notifications, [], `${reason}: the hook is silent`);
	}
});

test("an unresolvable or keyless Executor never reaches the session; only /advisor-models switches", { skip: stripSkip }, async () => {
	freshAgentDir({ ...fullConfig, executor: "greenpt/glm-5.3-flash", executorEffort: "medium" });
	const denied = await registered({ setModelOk: false });
	const ui = commandContext({ model: { provider: "greenpt", id: "deepseek-v4.1-flash-1017" } });
	await runSessionStart(denied.events, ui.ctx, "new");
	assert.deepEqual(denied.calls.models, [], "session_start never attempts a switch");
	assert.deepEqual(denied.calls.thinking, []);
	assert.deepEqual(ui.notifications, [], "session_start never warns about the Executor");

	freshAgentDir({ advisor: "greenpt/kimi-k3", advisorEffort: "high" });
	const follow = await registered();
	const followUi = commandContext({ model: { provider: "greenpt", id: "deepseek-v4.1-flash-1017" } });
	await runSessionStart(follow.events, followUi.ctx, "new");
	assert.deepEqual(follow.calls.models, [], "follow-session leaves the model untouched");
	assert.deepEqual(follow.calls.tools, [["ask_advisor", "record_advisor_outcome"]], "the advisor is still switched on");
	assert.deepEqual(followUi.notifications, []);
});

after(() => cleanup());


test("a model or thinking level the user selects becomes the saved Executor, only when an Executor is configured", { skip: stripSkip }, async () => {
	const dir = freshAgentDir({ ...fullConfig, executor: "greenpt/glm-5.3-flash", executorEffort: "medium" });
	const { events } = await registered();
	const fire = (name, event) => events.filter(([n]) => n === name).forEach(([, handler]) => handler(event, {}));
	fire("model_select", { model: { provider: "anthropic", id: "claude-opus-5-5" } });
	fire("thinking_level_select", { level: "off" });
	fire("thinking_level_select", { level: "low" });
	const saved = JSON.parse(readFileSync(join(dir, "advisor.json"), "utf8"));
	assert.equal(saved.executor, "anthropic/claude-opus-5-5");
	assert.equal(saved.executorEffort, "low");

	const follow = freshAgentDir({ advisor: "greenpt/kimi-k3" });
	fire("model_select", { model: { provider: "anthropic", id: "claude-opus-5-5" } });
	assert.equal(JSON.parse(readFileSync(join(follow, "advisor.json"), "utf8")).executor, undefined);
});