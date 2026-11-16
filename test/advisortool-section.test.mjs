/**
 * The before_agent_start advisor section: set when ask_advisor is active,
 * deleted when it is not, and the whole standing cost — both tool
 * serializations plus the section — inside its budget.
 */

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { cleanup, freshAgentDir, stripSkip } from "./advisortool-helpers.mjs";
import { registered, runSectionHandler } from "./advisortool-drivers.mjs";

test("#557 the section is set when ask_advisor is active and deleted when it is not; the standing cost stays inside the budget", { skip: stripSkip }, async () => {
	freshAgentDir();
	const { tools, events } = await registered({ active: ["ask_advisor", "record_advisor_outcome"] });
	const activeSections = await runSectionHandler(events);
	assert.match(
		activeSections.advisor_invocation_settings,
		/^- advisor model: greenpt\/deepseek-v4.1-flash-1017 \(effort: high\)\n- outcome logging: on\n- Policy: /,
	);
	assert.ok(activeSections.advisor_invocation_settings.length <= 350, `section is ${activeSections.advisor_invocation_settings.length} chars`);

	const { events: hiddenEvents } = await registered();
	const hiddenSections = await runSectionHandler(hiddenEvents);
	assert.equal("advisor_invocation_settings" in hiddenSections, false);

	const serialize = (tool) => JSON.stringify({ name: tool.name, description: tool.description, parameters: tool.parameters });
	const budget = serialize(tools[0]).length + serialize(tools[1]).length + activeSections.advisor_invocation_settings.length;
	assert.ok(budget <= 1800, `advisor standing cost is ${budget} chars, budget is 1800`);
});

after(() => cleanup());

