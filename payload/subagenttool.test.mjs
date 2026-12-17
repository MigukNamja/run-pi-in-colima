import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { box, home, cwd, modules, usage, single, textMessage, toolMessage, detailsFor, rendered } from "./subagenttool-fixture.mjs";

const stripSkip = process.features.typescript === "strip" ? false : "node has no native type stripping";
const bold = (text) => text;
const theme = { fg: (_color, text) => text, bold };

test("format: token scales, usage parts, and one call line per known tool", { skip: stripSkip }, async () => {
  const { format, formatToolCall } = await modules();
  let savedHome;
  try {
    savedHome = process.env.HOME;
    process.env.HOME = home;
    assert.equal(format.formatTokens(999), "999");
    assert.equal(format.formatTokens(1000), "1.0k");
    assert.equal(format.formatTokens(9999), "10.0k");
    assert.equal(format.formatTokens(10000), "10k");
    assert.equal(format.formatTokens(999999), "1000k");
    assert.equal(format.formatTokens(1000000), "1.0M");
    assert.equal(format.formatTokens(2500000), "2.5M");

    const stats = format.formatUsageStats(usage, "p/m");
    assert.match(stats, /^2 turns/);
    assert.match(stats, /↑1\.2k/);
    assert.match(stats, /↓340/);
    assert.match(stats, /R50/);
    assert.doesNotMatch(stats, /W/, "a zero cacheWrite must not render a part");
    assert.match(stats, /\$0\.0123/);
    assert.match(stats, /ctx:1\.5k/);
    assert.match(stats, /p\/m$/);
    assert.equal(format.formatUsageStats({ ...usage, turns: 1, cacheRead: 0, cost: 0, contextTokens: 0 }, undefined), "1 turn ↑1.2k ↓340");

    const fg = (color, text) => `${color}|${text}`;
    assert.equal(formatToolCall.formatToolCall("bash", { command: "ls -la" }, fg), "muted|$ toolOutput|ls -la");
    assert.match(formatToolCall.formatToolCall("read", { file_path: "/tmp/x", offset: 3, limit: 2 }, fg), /accent\|\/tmp\/x/);
    assert.match(formatToolCall.formatToolCall("read", { path: "/tmp/x", offset: 3, limit: 2 }, fg), /warning\|:3-4/, "an offset/limit range renders its warning part");
    assert.match(formatToolCall.formatToolCall("write", { path: "/tmp/x", content: "a\nb" }, fg), /\(2 lines\)/);
    assert.match(formatToolCall.formatToolCall("edit", { path: "/tmp/x" }, fg), /^muted\|edit /);
    assert.match(formatToolCall.formatToolCall("ls", { path: "/tmp" }, fg), /^muted\|ls /);
    assert.match(formatToolCall.formatToolCall("find", { pattern: "*.ts", path: "/tmp" }, fg), /accent\|\*\.ts/);
    assert.match(formatToolCall.formatToolCall("grep", { pattern: "needle", path: "/tmp" }, fg), /accent\|\/needle\//);
    assert.match(formatToolCall.formatToolCall("mystery", { a: 1 }, fg), /^accent\|mysterydim\| \{"a":1\}$/);
    assert.equal(formatToolCall.shortenPath("/opt/elsewhere"), "/opt/elsewhere");
    assert.match(formatToolCall.shortenPath(join(homedir(), "agents")), /^~\/agents$/);
  } finally {
    process.env.HOME = savedHome;
  }
});

test("renderCall: one preview per mode, the +N cap, and the scope tag", { skip: stripSkip }, async () => {
  const { renderCall } = await modules();
  const single = rendered(renderCall.renderCall({ agent: "a1", task: "short task" }, theme));
  assert.equal(single, "subagent a1 [user]\n  short task");
  assert.match(rendered(renderCall.renderCall({ agent: "a1", task: "x".repeat(100) }, theme)), /x{60}\.\.\./);

  const tasks = [1, 2, 3, 4].map((n) => ({ agent: `a${n}`, task: `t${n}` }));
  const parallel = rendered(renderCall.renderCall({ tasks, agentScope: "project" }, theme));
  assert.match(parallel, /^subagent parallel \(4 tasks\) \[project\]/);
  assert.match(parallel, /\.\.\. \+1 more/);

  const chain = rendered(renderCall.renderCall({ chain: [{ agent: "a", task: "first {previous}" }, ...tasks.slice(1)] }, theme));
  assert.match(chain, /^subagent chain \(4 steps\) \[user\]/);
  assert.match(chain, /1\. a first/, "the {previous} placeholder is stripped from the preview");
  assert.match(chain, /\.\.\. \+1 more/);

  assert.match(rendered(renderCall.renderCall({}, theme)), /^subagent \.\.\. \[user\]/);
});

test("renderers: single, chain and parallel results collapse and expand, and an undetailed result falls back to its text", { skip: stripSkip }, async () => {
  const { renderSingle, renderResult } = await modules();
  const ok = single({ messages: [toolMessage(["bash", "read"]), textMessage("final output")] });

  const collapsed = rendered(renderSingle.renderSingleResult(ok, false, theme));
  assert.match(collapsed, /^✓ a1 \(user\)/);
  assert.match(collapsed, /→ \$ ls -la/);
  assert.match(collapsed, /final output/);
  assert.match(collapsed, /2 turns/);

  const expanded = rendered(renderSingle.renderSingleResult(ok, true, theme));
  assert.match(expanded, /─── Task ───\n/);
  assert.match(expanded, /─── Output ───\n/);
  assert.match(expanded, /final output/);

  const failed = rendered(renderSingle.renderSingleResult(single({ exitCode: 1, stopReason: "error", errorMessage: "boom" }), false, theme));
  assert.match(failed, /^✗ a1 \(user\) \[error\]/);
  assert.match(failed, /Error: boom/);

  const empty = rendered(renderSingle.renderSingleResult(single({ messages: [] }), false, theme));
  assert.match(empty, /\(no output\)/);

  const chainDetails = detailsFor("chain", [
    single({ agent: "a", step: 1, messages: [textMessage("one")] }),
    single({ agent: "b", step: 2, exitCode: 1, stopReason: "error", messages: [] }),
  ]);
  const chainCollapsed = rendered(renderResult.renderSubagentResult({ content: [{ type: "text", text: "z" }], details: chainDetails }, { expanded: false }, theme));
  assert.match(chainCollapsed, /^✗ chain 1\/2 steps/);
  assert.match(chainCollapsed, /─── Step 1: a ✓/);
  assert.match(chainCollapsed, /\(Ctrl\+O to expand\)/);
  const chainExpanded = rendered(renderResult.renderSubagentResult({ content: [{ type: "text", text: "z" }], details: chainDetails }, { expanded: true }, theme));
  assert.match(chainExpanded, /Total: 4 turns/, "the expanded chain aggregates per-step usage");

  const running = detailsFor("parallel", [
    single({ agent: "a", exitCode: -1, messages: [] }),
    single({ agent: "b", messages: [textMessage("done")] }),
  ]);
  const runningText = rendered(renderResult.renderSubagentResult({ content: [{ type: "text", text: "z" }], details: running }, { expanded: true }, theme));
  assert.match(runningText, /^⏳ parallel 1\/2 done, 1 running/);
  assert.match(runningText, /\(running\.\.\.\)/);

  const done = detailsFor("parallel", [
    single({ agent: "a", messages: [textMessage("x")] }),
    single({ agent: "b", exitCode: 1, stopReason: "error", messages: [] }),
  ]);
  const doneText = rendered(renderResult.renderSubagentResult({ content: [{ type: "text", text: "z" }], details: done }, { expanded: false }, theme));
  assert.match(doneText, /^◐ parallel 1\/2 tasks/);
  assert.match(doneText, /Total: 4 turns/);

  assert.equal(rendered(renderResult.renderSubagentResult({ content: [{ type: "text", text: "only text" }] }, { expanded: false }, theme)), "only text");
  assert.equal(rendered(renderResult.renderSubagentResult({ content: [{ type: "text", text: "only text" }], details: detailsFor("single", []) }, { expanded: false }, theme)), "only text");
});

test("registration: the extension still registers exactly one subagent tool with the frozen surface", { skip: stripSkip }, async () => {
  const { index } = await modules();
  const registered = [];
  const pi = { registerTool: (definition) => registered.push(definition) };
  assert.equal(typeof pi.registerTool, "function", "the extension calls pi.registerTool across a dynamic module boundary no static reference can see, and the stub surface is asserted here so a dropped method fails at registration instead of inside the extension");
  index.default(pi);

  assert.equal(registered.length, 1);
  const tool = registered[0];
  assert.equal(tool.name, "subagent");
  assert.equal(tool.label, "Subagent");
  assert.equal(
    tool.description,
    `Delegate tasks to specialized subagents with isolated context. Modes: single (agent + task), parallel (tasks array), chain (sequential with {previous} placeholder). Default agent scope is "user" (from ${join(home, "agents")}). To enable project-local agents in .pi/agents, set agentScope: "both" (or "project").`,
  );
  assert.deepEqual(Object.keys(tool.parameters.properties), ["agent", "task", "tasks", "chain", "agentScope", "confirmProjectAgents", "cwd"]);
  assert.equal(tool.parameters.properties.tasks.items.properties.agent.description, "Name of the agent to invoke");
  assert.equal(tool.parameters.properties.chain.items.properties.task.description, "Task with optional {previous} placeholder for prior output");
  assert.equal(tool.parameters.properties.confirmProjectAgents.description, "Prompt before running project-local agents. Default: true.");
  assert.deepEqual(tool.parameters.properties.agentScope.enum, ["user", "project", "both"]);
  for (const handler of ["execute", "renderCall", "renderResult"]) {
    assert.equal(typeof tool[handler], "function", `${handler} must be wired on the registration descriptor`);
  }
  const result = await tool.execute("call-id", { agent: "nope", task: "hello" }, undefined, undefined, {
    cwd,
    model: { provider: "prov", id: "mid" },
    thinkingLevel: "medium",
    hasUI: false,
    isProjectTrusted: () => true,
    ui: { confirm: async () => true },
  });
  assert.match(result.content[0].text, /^Agent failed: Unknown agent: "nope"/, "the registered execute is the split package's dispatch, not a stub");
});

test.after(() => rmSync(box, { recursive: true, force: true }));
