/**
 * record_advisor_outcome: the package's JSONL shape at the package's
 * path (adviceHash stable across adviceIds, the 32-byte salt), the
 * refusals, the advisor.json switch, and the oversized-log rotation.
 */

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, freshAgentDir, stripSkip, writeAdvisorConfig } from "./advisortool-helpers.mjs";
import { callTool, registered } from "./advisortool-drivers.mjs";
import { toolContext } from "./advisortool-registries.mjs";

test("#557 the outcome record appends the package's JSONL shape at the package's path", { skip: stripSkip }, async () => {
	const agentDir = freshAgentDir();
	const { tools } = await registered();
	const result = await callTool(tools[0], {}, toolContext());
	assert.ok(result.details.adviceId);
	const recorded = await callTool(tools[1], { adviceId: result.details.adviceId, adoption: "followed", validationStatus: "passed" }, toolContext());
	assert.equal(recorded.details.recorded, true);
	const logPath = join(agentDir, "advisor-outcomes.jsonl");
	assert.equal(existsSync(logPath), true);
	const raw = readFileSync(logPath, "utf8").trim();
	const line = JSON.parse(raw);
	assert.deepEqual(Object.keys(line), ["adoption", "adviceHash", "timestamp", "trigger", "v", "validationStatus"]);
	assert.equal(line.adoption, "followed");
	assert.equal(line.validationStatus, "passed");
	assert.equal(line.trigger, "executor-requested");
	assert.equal(line.v, 1);
	assert.match(line.adviceHash, /^[0-9a-f]{16}$/);
	assert.ok(!Number.isNaN(Date.parse(line.timestamp)));
	const saltPath = join(agentDir, "advisor-outcomes-salt");
	assert.equal(existsSync(saltPath), true);
	assert.equal(statSync(saltPath).size, 32);

	const again = await callTool(tools[1], { adviceId: result.details.adviceId, adoption: "followed", validationStatus: "passed" }, toolContext());
	assert.equal(again.isError, true);
	assert.match(again.content[0].text, /Unknown, already recorded, or expired adviceId/);

	const unknown = await callTool(tools[1], { adviceId: "never-issued", adoption: "followed", validationStatus: "passed" }, toolContext());
	assert.equal(unknown.isError, true);

	const second = await callTool(tools[0], {}, toolContext());
	await callTool(tools[1], { adviceId: second.details.adviceId, adoption: "not-followed", validationStatus: "failed" }, toolContext());
	const lines = readFileSync(logPath, "utf8").trim().split("\n").map((entry) => JSON.parse(entry));
	assert.equal(lines.length, 2);
	assert.equal(lines[1].adviceHash, line.adviceHash, "same advice text hashes identically across adviceIds");
	assert.deepEqual([lines[1].adoption, lines[1].validationStatus], ["not-followed", "failed"]);
});

test("#557 outcome logging honours the advisor.json switch and rotates an oversized log", { skip: stripSkip }, async () => {
	const agentDir = freshAgentDir({ advisor: "prov/primary", advisorOutcomeLogging: false });
	const { tools } = await registered();
	const consult = await callTool(tools[0], {}, toolContext());
	const refused = await callTool(tools[1], { adviceId: consult.details.adviceId, adoption: "followed", validationStatus: "passed" }, toolContext());
	assert.equal(refused.details.recorded, false);
	assert.equal(refused.isError, undefined);
	assert.equal(existsSync(join(agentDir, "advisor-outcomes.jsonl")), false);

	writeAdvisorConfig({ advisor: "prov/primary", advisorOutcomeLogging: true });
	const big = Array.from({ length: 1_100 }, (_, i) => JSON.stringify({ adoption: "unknown", adviceHash: `seed${i}`.padEnd(16, "0"), timestamp: "2026-01-01T00:00:00.000Z", trigger: "executor-requested", v: 1, validationStatus: "unknown", note: "x".repeat(900) })).join("\n");
	writeFileSync(join(agentDir, "advisor-outcomes.jsonl"), `${big}\n`);
	const advice = await callTool(tools[0], {}, toolContext());
	const recorded = await callTool(tools[1], { adviceId: advice.details.adviceId, adoption: "unknown", validationStatus: "not-run" }, toolContext());
	assert.equal(recorded.details.recorded, true);
	const lines = readFileSync(join(agentDir, "advisor-outcomes.jsonl"), "utf8").trim().split("\n");
	assert.equal(lines.length, 1_001);
	assert.match(lines.at(-1), /"validationStatus":"not-run"/);
});

after(() => cleanup());

