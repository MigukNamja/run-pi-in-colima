/**
 * /advisor-models' happy path: the five-prompt picker persisting the
 * picked refs to the live advisor.json copy and the workspace
 * advisor.pick.json (pretty-printed, newline-terminated, unknown keys
 * preserved), and the default/follow-session picks omitting their keys —
 * the executor keys replaced wholesale.
 */

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { box, cleanup, freshAgentDir, fullConfig, stripSkip } from "./advisortool-helpers.mjs";
import { commandContext, registered, runCommand, withSessionDir } from "./advisortool-drivers.mjs";
import { DEFAULT_EFFORT, FOLLOW, NO_FALLBACK } from "./advisortool-registries.mjs";

test("#595 the picker persists the picked refs to the live copy and the workspace pick, preserving unknown keys", { skip: stripSkip }, async () => {
	const agentDir = freshAgentDir({ ...fullConfig, executor: "greenpt/glm-5.3-flash", executorEffort: "medium" });
	const sandcastle = join(box, "workspace", ".sandcastle");
	mkdirSync(sandcastle, { recursive: true });
	const { commands, calls } = await registered();
	const ui = commandContext({ picks: ["greenpt/glm-5.3-flash", "✓ medium", "greenpt/kimi-k3", "✓ high", NO_FALLBACK] });
	await withSessionDir(sandcastle, () => runCommand(commands, ui.ctx));

	assert.deepEqual(ui.prompts.map((prompt) => prompt.title), [
		"Select Executor Model",
		"Select Executor Reasoning/Thinking Level",
		"Select Advisor Model",
		"Select Advisor Reasoning/Thinking Level",
		"Select Fallback Advisor Model (optional)",
	]);
	assert.deepEqual(ui.prompts[2].options.slice(0, 2), ["greenpt/deepseek-v4.1-flash-1017", "greenpt/glm-5.3-flash"]);
	assert.ok(ui.prompts[2].options.includes("greenpt/kimi-k3"));
	assert.deepEqual(ui.prompts[4].options.slice(0, 2), ["tensorx/deepseek/deepseek-v4.1-flash-1017", NO_FALLBACK], "the configured fallback is the pre-highlighted default, never hidden behind (no fallback)");
	assert.ok(ui.prompts[4].options.includes("tensorx/deepseek/deepseek-v4.1-flash-1017"), "the configured fallback must stay selectable even off-registry");
	assert.deepEqual(
		ui.prompts[0].options,
		["greenpt/glm-5.3-flash", "greenpt/deepseek-v4.1-flash-1017", "greenpt/kimi-k3", "tensorx/deepseek/deepseek-v4.1-flash-1017", FOLLOW],
		"the configured Executor is the pre-highlighted default; (follow the session model) is never first while one is configured (#616)",
	);

	const expected = {
		advisor: "greenpt/kimi-k3",
		advisorEffort: "high",
		executor: "greenpt/glm-5.3-flash",
		executorEffort: "medium",
		advisorOutcomeLogging: true,
	};
	for (const path of [join(agentDir, "advisor.json"), join(sandcastle, "advisor.pick.json")]) {
		const raw = readFileSync(path, "utf8");
		assert.deepEqual(JSON.parse(raw), expected);
		assert.ok(raw.endsWith("}\n"), "the written config is newline-terminated");
		assert.ok(raw.includes("\n  \""), "the written config is pretty-printed");
	}
	assert.equal(ui.notifications.length, 1);
	assert.match(ui.notifications[0].message, /Saved Executor \+ Advisor configurations to/);
	assert.match(ui.notifications[0].message, /advisor\.json and \S*advisor\.pick\.json/);
	assert.deepEqual(calls.models, ["greenpt/glm-5.3-flash"], "the session model switches to the picked Executor, like /model");
	assert.deepEqual(calls.thinking, ["medium"], "the picked Executor effort becomes the session thinking level");
	assert.deepEqual(calls.tools, [["ask_advisor", "record_advisor_outcome"]], "the advisor tools are switched on");
	assert.match(ui.notifications[0].message, /the session model is now greenpt\/glm-5\.3-flash \(thinking: medium\)/);
});

test("#595 Default effort, no-fallback, and follow-session omit their keys; the pick replaces executor keys wholesale", { skip: stripSkip }, async () => {
	const agentDir = freshAgentDir({
		advisor: "greenpt/kimi-k3",
		advisorEffort: "high",
		advisorFallbackModel: "prov/fb",
		executor: "greenpt/glm-5.3-flash",
		executorEffort: "low",
		advisorOutcomeLogging: true,
	});
	const { commands, calls } = await registered();
	const ui = commandContext({ picks: [FOLLOW, "greenpt/kimi-k3", DEFAULT_EFFORT, NO_FALLBACK] });
	await runCommand(commands, ui.ctx);
	assert.deepEqual(calls.models, [], "follow-session leaves the session model alone");
	assert.deepEqual(calls.thinking, []);
	assert.deepEqual(calls.tools, [["ask_advisor", "record_advisor_outcome"]], "the advisor tools are switched on regardless");
	assert.deepEqual(readFileSync(join(agentDir, "advisor.json"), "utf8"), `${JSON.stringify({ advisor: "greenpt/kimi-k3", advisorOutcomeLogging: true }, null, 2)}\n`);
	assert.match(ui.notifications[0].message, /the configured Executor greenpt\/glm-5\.3-flash was removed/, "the completion message names the removal (#616)");
	assert.match(ui.notifications[0].message, /the Executor follows the session model/);
	assert.deepEqual(ui.prompts.map((prompt) => prompt.title), [
		"Select Executor Model",
		"Select Advisor Model",
		"Select Advisor Reasoning/Thinking Level",
		"Select Fallback Advisor Model (optional)",
	], "follow-session skips the executor effort prompt");
});

after(() => cleanup());

