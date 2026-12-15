import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { box, cwd, modules, usage, single, textMessage, toolMessage } from "./subagenttool-fixture.mjs";

const stripSkip = process.features.typescript === "strip" ? false : "node has no native type stripping";

test("output: final text, failure classification, error selection, and the 50 KiB per-task cap", { skip: stripSkip }, async () => {
  const { output, limits } = await modules();
  const messages = [textMessage("first"), { role: "user", content: [{ type: "text", text: "u" }] }, textMessage("last")];
  assert.equal(output.getFinalOutput(messages), "last");
  assert.equal(output.getFinalOutput([]), "");

  assert.equal(output.isFailedResult(single({ exitCode: 1 })), true);
  assert.equal(output.isFailedResult(single({ stopReason: "error" })), true);
  assert.equal(output.isFailedResult(single({ stopReason: "aborted" })), true);
  assert.equal(output.isFailedResult(single({ stopReason: "end" })), false);

  assert.equal(output.getResultOutput(single({ exitCode: 1, errorMessage: "boom", stderr: "noise" })), "boom");
  assert.equal(output.getResultOutput(single({ exitCode: 1, stderr: "noise" })), "noise");
  assert.equal(output.getResultOutput(single({ exitCode: 1, messages: [textMessage("partial")] })), "partial");
  assert.equal(output.getResultOutput(single({ exitCode: 1 })), "(no output)");
  assert.equal(output.getResultOutput(single({ messages: [] })), "(no output)");

  const short = "a".repeat(100);
  assert.equal(output.truncateParallelOutput(short), short);
  const overCap = "b".repeat(limits.PER_TASK_OUTPUT_CAP + 10);
  const capped = output.truncateParallelOutput(overCap);
  assert.match(capped, /\[Output truncated: 10 bytes omitted\. Full output preserved in tool details\.\]$/);
  assert.ok(Buffer.byteLength(capped.split("\n\n[Output truncated")[0], "utf8") <= limits.PER_TASK_OUTPUT_CAP);

  const wide = "é".repeat(limits.PER_TASK_OUTPUT_CAP / 2 + 10);
  const wideCap = output.truncateParallelOutput(wide);
  const head = wideCap.split("\n\n[Output truncated")[0];
  assert.ok(Buffer.byteLength(head, "utf8") <= limits.PER_TASK_OUTPUT_CAP, "a multibyte boundary must not exceed the byte cap");
  assert.ok(Buffer.byteLength(head, "utf8") > limits.PER_TASK_OUTPUT_CAP - 4, "the cap trims bytes, not characters-per-byte");
});

test("output: display items carry assistant text and tool calls only; usage aggregation sums every field but contextTokens", { skip: stripSkip }, async () => {
  const { output } = await modules();
  const messages = [
    { role: "user", content: [{ type: "text", text: "ignored" }] },
    toolMessage(["bash"]),
    textMessage("answer"),
  ];
  assert.deepEqual(output.getDisplayItems(messages), [
    { type: "toolCall", name: "bash", args: { command: "ls -la" } },
    { type: "text", text: "answer" },
  ]);

  const totals = output.aggregateUsage([single(), single({ usage: { ...usage, input: 1, output: 2, cacheRead: 3, cacheWrite: 4, cost: 0.5, contextTokens: 99, turns: 7 } })]);
  assert.deepEqual(totals, {
    input: 1201,
    output: 342,
    cacheRead: 53,
    cacheWrite: 4,
    cost: 0.5123,
    contextTokens: 0,
    turns: 9,
  });
});

test("details factory: mode, scope, project agents dir, and the results it was called with", { skip: stripSkip }, async () => {
  const { details } = await modules();
  const make = details.createDetailsFactory("both", "/repo/.pi/agents");
  const results = [single()];
  assert.deepEqual(make("chain")(results), { mode: "chain", agentScope: "both", projectAgentsDir: "/repo/.pi/agents", results });
});

test("mode validation: zero or two shapes is the same refusal naming the available agents", { skip: stripSkip }, async () => {
  const { execute } = await modules();
  const ctx = {
    cwd,
    model: { provider: "prov", id: "mid" },
    thinkingLevel: "medium",
    hasUI: false,
    isProjectTrusted: () => true,
    ui: { confirm: async () => true },
  };
  const bare = await execute.executeSubagentTool({}, undefined, undefined, ctx);
  assert.match(bare.content[0].text, /^Invalid parameters\. Provide exactly one mode\.\nAvailable agents: /);
  assert.match(bare.content[0].text, /pinned \(user\)/);
  assert.match(bare.content[0].text, /echoer \(user\)/);
  assert.deepEqual(bare.details.results, []);
  assert.equal(bare.details.mode, "single");

  const two = await execute.executeSubagentTool({ agent: "pinned", task: "t", tasks: [{ agent: "pinned", task: "t" }] }, undefined, undefined, ctx);
  assert.equal(two.content[0].text, bare.content[0].text, "two shapes is the same refusal as none");

  const unknown = await execute.executeSubagentTool({ agent: "nope", task: "hello" }, undefined, undefined, ctx);
  assert.match(unknown.content[0].text, /^Agent failed: Unknown agent: "nope"\. Available agents: "\w+", "\w+"\.$/);
  assert.match(unknown.content[0].text, /"pinned"/);
  assert.match(unknown.content[0].text, /"echoer"/);
  assert.equal(unknown.isError, true);
  assert.equal(unknown.details.results.length, 1);
  assert.equal(unknown.details.results[0].agentSource, "unknown");
});

test("project gate: user scope never asks, project agents ask once, and a decline is the named refusal", { skip: stripSkip }, async () => {
  const { gate } = await modules();
  const agents = [
    { name: "proj", source: "project", description: "d", systemPrompt: "s", filePath: "/r/.pi/agents/proj.md" },
  ];
  const asked = [];
  const makeCtx = (answer) => ({ mode: "tui", hasUI: true, isProjectTrusted: () => false, ui: { confirm: async (title, body) => (asked.push({ title, body }), answer) } });
  const request = (over = {}) => ({
    params: { agent: "proj", task: "t" },
    agents,
    agentScope: "project",
    confirmProjectAgents: true,
    projectAgentsDir: "/r/.pi/agents",
    mode: "single",
    ...over,
  });

  assert.deepEqual(await gate.projectAgentGate(request({ agentScope: "user" }), makeCtx(false)), { approved: true });
  assert.deepEqual(asked, [], "user scope never owes a dialog");

  const declined = await gate.projectAgentGate(request(), makeCtx(false));
  assert.deepEqual(declined, { approved: false, message: "Canceled: project-local agents not approved.", mode: "single" });
  assert.equal(asked.length, 1);
  assert.equal(asked[0].title, "Run project-local agents?");
  assert.match(asked[0].body, /Agents: proj/);
  assert.match(asked[0].body, /Source: \/r\/\.pi\/agents/);

  assert.deepEqual(await gate.projectAgentGate(request(), makeCtx(true)), { approved: true });
  assert.deepEqual(await gate.projectAgentGate(request({ confirmProjectAgents: false }), makeCtx(false)), { approved: true });
  assert.deepEqual(await gate.projectAgentGate(request({ params: { agent: "pinned", task: "t" } }), makeCtx(false)), { approved: true });
});

test("concurrency: the parallel worker pool preserves order and never exceeds its limit", { skip: stripSkip }, async () => {
  const { concurrency } = await modules();
  let inFlight = 0;
  let peak = 0;
  const out = await concurrency.mapWithConcurrencyLimit([1, 2, 3, 4, 5, 6], 2, async (n) => {
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    await new Promise((r) => setImmediate(r));
    inFlight -= 1;
    return n * 2;
  });
  assert.deepEqual(out, [2, 4, 6, 8, 10, 12]);
  assert.ok(peak <= 2, `peak concurrency ${peak} exceeded the limit`);
  assert.deepEqual(await concurrency.mapWithConcurrencyLimit([], 4, async () => 1), []);
});

test.after(() => rmSync(box, { recursive: true, force: true }));

test.after(() => rmSync(box, { recursive: true, force: true }));
