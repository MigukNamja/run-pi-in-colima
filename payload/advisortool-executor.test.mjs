/**
 * The Executor is the standing main model (#1335): session_start re-applies
 * the advisor.json Executor on startup/new/reload (a pinned launcher never
 * wins a /new), leaves resume/fork alone, and a plain /model pick is
 * temporary — the sync that rewrote the saved Executor is gone, so only a
 * deliberate /advisor-models pick changes it.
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

test("#1335 a pinned launcher never wins a /new: startup/new/reload reopen on the Executor; resume/fork are untouched", { skip: stripSkip }, async () => {
	freshAgentDir({ ...fullConfig, executor: "greenpt/glm-5.3-flash", executorEffort: "medium" });
	for (const reason of ["startup", "new", "reload"]) {
		const { events, calls } = await registered();
		const ui = commandContext({ model: { provider: "greenpt", id: "deepseek-v4.1-flash-1017" } });
		await runSessionStart(events, ui.ctx, reason);
		assert.deepEqual(calls.models, ["greenpt/glm-5.3-flash"], `${reason}: the session reopens on the Executor`);
		assert.deepEqual(calls.thinking, ["medium"], `${reason}: the Executor effort rides along`);
		assert.deepEqual(calls.tools, [["ask_advisor", "record_advisor_outcome"]], `${reason}: the advisor tools are on`);
		assert.deepEqual(ui.notifications, [], `${reason}: a successful switch is silent`);
	}
	for (const reason of ["resume", "fork"]) {
		const { events, calls } = await registered();
		const ui = commandContext({ model: { provider: "greenpt", id: "deepseek-v4.1-flash-1017" } });
		await runSessionStart(events, ui.ctx, reason);
		assert.deepEqual(calls.models, [], `${reason}: the restored session keeps its model`);
		assert.deepEqual(calls.thinking, []);
		assert.deepEqual(calls.tools, [["ask_advisor", "record_advisor_outcome"]], `${reason}: the advisor tools are on`);
		assert.deepEqual(ui.notifications, []);
	}
});

test("#1335 already on the Executor, follow-session, and a failed switch: no switch, a warning only when it fails", { skip: stripSkip }, async () => {
	freshAgentDir({ ...fullConfig, executor: "greenpt/glm-5.3-flash", executorEffort: "medium" });
	const aligned = await registered();
	const alignedUi = commandContext({ model: { provider: "greenpt", id: "glm-5.3-flash" } });
	await runSessionStart(aligned.events, alignedUi.ctx, "new");
	assert.deepEqual(aligned.calls.models, [], "the session already sits on the Executor");
	assert.deepEqual(aligned.calls.thinking, [], "the effort is not re-applied when no switch happens");

	const denied = await registered({ setModelOk: false });
	const deniedUi = commandContext({ model: { provider: "greenpt", id: "deepseek-v4.1-flash-1017" } });
	await runSessionStart(denied.events, deniedUi.ctx, "new");
	assert.equal(deniedUi.notifications[0].type, "warning");
	assert.match(deniedUi.notifications[0].message, /^the Executor was not switched/);

	freshAgentDir({ advisor: "greenpt/kimi-k3", advisorEffort: "high" });
	const follow = await registered();
	const followUi = commandContext({ model: { provider: "greenpt", id: "deepseek-v4.1-flash-1017" } });
	await runSessionStart(follow.events, followUi.ctx, "new");
	assert.deepEqual(follow.calls.models, [], "follow-session leaves the model untouched");
	assert.deepEqual(follow.calls.tools, [["ask_advisor", "record_advisor_outcome"]], "the advisor is still switched on");
	assert.deepEqual(followUi.notifications, []);
});

after(() => cleanup());

test("#1335 a plain /model pick is temporary: no sync rewrites the saved Executor", { skip: stripSkip }, async () => {
	const dir = freshAgentDir({ ...fullConfig, executor: "greenpt/glm-5.3-flash", executorEffort: "medium" });
	const before = readFileSync(join(dir, "advisor.json"), "utf8");
	const { events } = await registered();
	assert.deepEqual(
		events.map(([event]) => event).filter((event) => event === "model_select" || event === "thinking_level_select"),
		[],
		"the extension registers no model_select/thinking_level_select sync",
	);
	assert.equal(readFileSync(join(dir, "advisor.json"), "utf8"), before);
});