/**
 * Seam: .sandcastle/.pi/extensions/advisor — the shipped advisor
 * extension's owner suite. This entry keeps the registration pins: the
 * two advisor tools with the session_start advisor-tools activation and
 * the before_agent_start section hook, and /advisor-models as the one
 * command. The topic siblings continue the family
 * (advisortool-helpers.mjs is the sandboxed-module harness,
 * advisortool-registries.mjs the stream/model fakes,
 * advisortool-drivers.mjs the pi/event/command drivers): consult,
 * followup, outcomes, section, executor, picker, picker-guards, e2e.
 */

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { cleanup, stripSkip } from "./advisortool-helpers.mjs";
import { registered } from "./advisortool-drivers.mjs";

test("#557 registration — the two advisor tools, the session_start tools activation, and the before_agent_start section hook", { skip: stripSkip }, async () => {
	const { tools, events } = await registered();
	assert.deepEqual(tools.map((tool) => tool.name), ["ask_advisor", "record_advisor_outcome"]);
	assert.deepEqual(events.map(([event]) => event), ["session_start", "model_select", "thinking_level_select", "before_agent_start"]);
	const ask = tools[0];
	assert.deepEqual(Object.keys(ask.parameters.properties).sort(), ["draft", "followUpTo", "gitContext", "question"]);
	assert.deepEqual(ask.parameters.properties.gitContext.enum, ["none", "summary", "full"]);
	assert.ok(ask.promptSnippet.length > 0);
	assert.equal(tools[1].promptGuidelines, undefined);
	assert.equal(tools[0].promptGuidelines, undefined);
});

test("#595 registration — /advisor-models is the one command; the bare /advisor stays retired", { skip: stripSkip }, async () => {
	const { commands, events } = await registered();
	assert.deepEqual([...commands.keys()], ["advisor-models"]);
	assert.match(commands.get("advisor-models").description, /Executor, Advisor, and optional fallback/);
	assert.deepEqual(events.map(([event]) => event), ["session_start", "model_select", "thinking_level_select", "before_agent_start"]);
});

after(() => cleanup());

