/**
 * #616's reported symptom end to end: /new opens on the saved Executor,
 * the deliberate re-pick keeps it in both files, and only a
 * follow-session pick returns the next /new to the launcher default —
 * silently.
 */

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { box, cleanup, freshAgentDir, fullConfig, stripSkip } from "./advisortool-helpers.mjs";
import { commandContext, registered, runCommand, runSessionStart, withSessionDir } from "./advisortool-drivers.mjs";
import { DEFAULT_EFFORT, FOLLOW, NO_FALLBACK } from "./advisortool-registries.mjs";

test("#616 the reported symptom end to end — /new opens on the saved Executor, and only a deliberate follow-session pick returns the next /new to the launcher default", { skip: stripSkip }, async () => {
	const agentDir = freshAgentDir({ ...fullConfig, executor: "greenpt/deepseek-v4.1-flash-1017", executorEffort: "high" });
	const sandcastle = join(box, "e2e", ".sandcastle");
	mkdirSync(sandcastle, { recursive: true });
	const { events, calls, commands } = await registered();
	const launcherDefault = { provider: "greenpt", id: "glm-5.3-flash" };

	const opened = commandContext({ model: launcherDefault });
	await runSessionStart(events, opened.ctx, "new");
	assert.deepEqual(calls.models, ["greenpt/deepseek-v4.1-flash-1017"], "a /new with the Executor saved opens on it, not the launcher default");
	assert.deepEqual(opened.notifications, [
		{ message: "advisor.json Executor: the session model is now greenpt/deepseek-v4.1-flash-1017 (thinking: high)", type: "info" },
	]);

	const keep = commandContext({ picks: ["greenpt/deepseek-v4.1-flash-1017", DEFAULT_EFFORT, "greenpt/kimi-k3", "high", NO_FALLBACK] });
	await withSessionDir(sandcastle, () => runCommand(commands, keep.ctx));
	assert.match(keep.notifications[0].message, /Saved Executor \+ Advisor configurations to .*advisor\.json and \S*advisor\.pick\.json/);
	assert.match(keep.notifications[0].message, /the session model is now greenpt\/deepseek-v4\.1-flash-1017 \(thinking: default\)/);
	for (const path of [join(agentDir, "advisor.json"), join(sandcastle, "advisor.pick.json")]) {
		assert.equal(JSON.parse(readFileSync(path, "utf8")).executor, "greenpt/deepseek-v4.1-flash-1017", "the pick keeps the Executor in both files");
	}
	assert.deepEqual(calls.models, ["greenpt/deepseek-v4.1-flash-1017", "greenpt/deepseek-v4.1-flash-1017"]);

	const follow = commandContext({ picks: [FOLLOW, "greenpt/kimi-k3", DEFAULT_EFFORT, NO_FALLBACK] });
	await withSessionDir(sandcastle, () => runCommand(commands, follow.ctx));
	assert.match(follow.notifications[0].message, /the configured Executor greenpt\/deepseek-v4\.1-flash-1017 was removed/);
	assert.equal("executor" in JSON.parse(readFileSync(join(agentDir, "advisor.json"), "utf8")), false);

	const next = commandContext({ model: launcherDefault });
	await runSessionStart(events, next.ctx, "new");
	assert.deepEqual(calls.models, ["greenpt/deepseek-v4.1-flash-1017", "greenpt/deepseek-v4.1-flash-1017"], "no executor key: the launcher default stands");
	assert.deepEqual(next.notifications, [], "no error, no noise");
});

after(() => cleanup());

