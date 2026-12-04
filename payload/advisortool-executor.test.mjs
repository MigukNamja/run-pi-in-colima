/**
 * The session_start Executor restore (#608): a new session opens on the
 * saved Executor at its effort with the advisor tools on, resume/fork
 * keep their own model, an already-settled session stays silent, a
 * keyless Executor warns without switching, and no Executor key means
 * no switch.
 */

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, freshAgentDir, fullConfig, stripSkip } from "./advisortool-helpers.mjs";
import { commandContext, registered, runSessionStart } from "./advisortool-drivers.mjs";

test("#608 a new session starts on the Executor in advisor.json, at its effort, with the advisor tools on", { skip: stripSkip }, async () => {
	freshAgentDir({ ...fullConfig, executor: "greenpt/glm-5.3-flash", executorEffort: "medium" });
	for (const reason of ["startup", "new", "reload"]) {
		const { events, calls } = await registered();
		const ui = commandContext({ model: { provider: "greenpt", id: "deepseek-v4.1-flash-1017" } });
		await runSessionStart(events, ui.ctx, reason);
		assert.deepEqual(calls.models, ["greenpt/glm-5.3-flash"], `${reason}: the Executor becomes the session model`);
		assert.deepEqual(calls.thinking, ["medium"], `${reason}: the Executor effort becomes the thinking level`);
		assert.deepEqual(calls.tools, [["ask_advisor", "record_advisor_outcome"]], `${reason}: the advisor tools are on`);
		assert.deepEqual(ui.notifications, [
			{ message: "advisor.json Executor: the session model is now greenpt/glm-5.3-flash (thinking: medium)", type: "info" },
		]);
	}
});

test("#608 a resumed or forked session keeps its own model, and an Executor already in place is silent", { skip: stripSkip }, async () => {
	freshAgentDir({ ...fullConfig, executor: "greenpt/glm-5.3-flash", executorEffort: "medium" });
	const { events, calls } = await registered();
	for (const reason of ["resume", "fork"]) {
		const ui = commandContext({ model: { provider: "greenpt", id: "deepseek-v4.1-flash-1017" } });
		await runSessionStart(events, ui.ctx, reason);
		assert.deepEqual(ui.notifications, [], `${reason}: the restore is silent`);
	}
	assert.deepEqual(calls.models, [], "resume/fork never switch the model");
	assert.deepEqual(calls.thinking, [], "resume/fork never touch the thinking level");
	assert.deepEqual(calls.tools, [], "resume/fork never change the tool set");

	const settled = commandContext({ model: { provider: "greenpt", id: "glm-5.3-flash" } });
	await runSessionStart(events, settled.ctx, "new");
	assert.deepEqual(calls.models, [], "a session already on the Executor is not switched again");
	assert.deepEqual(calls.thinking, ["medium"], "the configured effort still applies");
	assert.deepEqual(settled.notifications, [], "nothing to report when the model already matches");
});

test("#608 an Executor with no credentials warns and leaves the session model alone; no Executor key means no switch", { skip: stripSkip }, async () => {
	freshAgentDir({ ...fullConfig, executor: "greenpt/glm-5.3-flash", executorEffort: "medium" });
	const denied = await registered({ setModelOk: false });
	const ui = commandContext({ model: { provider: "greenpt", id: "deepseek-v4.1-flash-1017" } });
	await runSessionStart(denied.events, ui.ctx, "new");
	assert.deepEqual(denied.calls.models, []);
	assert.deepEqual(ui.notifications, [{ message: "advisor.json Executor: the Executor was not switched — no API key for greenpt/glm-5.3-flash", type: "warning" }]);

	freshAgentDir({ advisor: "greenpt/kimi-k3", advisorEffort: "high" });
	const follow = await registered();
	const followUi = commandContext({ model: { provider: "greenpt", id: "deepseek-v4.1-flash-1017" } });
	await runSessionStart(follow.events, followUi.ctx, "new");
	assert.deepEqual(follow.calls.models, [], "follow-session leaves the model untouched");
	assert.deepEqual(follow.calls.tools, [["ask_advisor", "record_advisor_outcome"]], "the advisor is still switched on");
	assert.deepEqual(followUi.notifications, []);
});

test("a session launched with an explicit --model keeps it; the Executor does not override", { skip: stripSkip }, async () => {
	freshAgentDir({ ...fullConfig, executor: "greenpt/glm-5.3-flash", executorEffort: "medium" });
	const saved = process.argv;
	process.argv = [...saved, "--model", "splash/unsloth/Qwen3.8-27B-GGUF:UD-Q4_K_M"];
	try {
		const { events, calls } = await registered();
		const ui = commandContext({ model: { provider: "splash", id: "unsloth/Qwen3.8-27B-GGUF:UD-Q4_K_M" } });
		await runSessionStart(events, ui.ctx, "new");
		assert.deepEqual(calls.models, [], "the launcher's model is not replaced");
		assert.deepEqual(ui.notifications, []);
		assert.deepEqual(calls.tools, [["ask_advisor", "record_advisor_outcome"]], "the advisor tools still come on");
	} finally {
		process.argv = saved;
	}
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
