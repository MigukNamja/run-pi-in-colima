import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { cpTree } from "../harness/lib/cptree.mjs";
const ROOT = resolve(import.meta.dirname, "..");
const PKG = resolve(ROOT, ".sandcastle", ".pi", "extensions", "subagent");
const stripSkip = process.features.typescript === "strip" ? false : "node has no native type stripping";

const box = mkdtempSync(join(tmpdir(), "subagent-tool-"));
const home = join(box, "home");
const cwd = join(box, "project");
const pkg = join(box, "subagent");

function writePackage(name, source) {
  const dir = join(box, "node_modules", name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module", main: "index.mjs", exports: { ".": "./index.mjs" } }));
  writeFileSync(join(dir, "index.mjs"), source);
}

writeFileSync(join(box, "package.json"), JSON.stringify({ type: "module" }));
mkdirSync(cwd, { recursive: true });
cpTree(PKG, pkg, { recursive: true });
mkdirSync(join(home, "agents"), { recursive: true });
writeFileSync(
  join(home, "agents", "pinned.md"),
  "---\nname: pinned\ndescription: a pinned worker\nmodel: p/m\ntools: [read, bash]\n---\nYou are pinned.\n",
);
writeFileSync(
  join(home, "agents", "echoer.md"),
  "---\nname: echoer\ndescription: echoes the task\n---\nEcho everything.\n",
);
process.env.SUBAGENT_TEST_HOME = home;

writePackage(
  "@earendil-works/pi-coding-agent",
  `export const CONFIG_DIR_NAME = ".pi";
export function getAgentDir() { return process.env.SUBAGENT_TEST_HOME; }
export function withFileMutationQueue(_path, fn) { return fn(); }
export function getMarkdownTheme() { return {}; }
export function formatReadLineRange(offset, limit) {
  if (offset == null && limit == null) return "";
  if (limit == null) return ":" + offset;
  const start = offset == null ? 1 : offset;
  return ":" + start + "-" + (start + limit - 1);
}
export function parseFrontmatter(text) {
  const m = text.match(/^---\\n([\\s\\S]*?)\\n---\\n?([\\s\\S]*)$/);
  if (!m) return { frontmatter: {}, body: text };
  const frontmatter = {};
  for (const line of m[1].split("\\n")) {
    const at = line.indexOf(":");
    if (at < 0) continue;
    const key = line.slice(0, at).trim();
    let value = line.slice(at + 1).trim();
    if (value.startsWith("[") && value.endsWith("]")) value = value.slice(1, -1).split(",").map((s) => s.trim());
    frontmatter[key] = value;
  }
  return { frontmatter, body: m[2] };
}
`,
);

writePackage(
  "@earendil-works/pi-tui",
  `export class Text { constructor(text) { this.text = text; } }
export class Container { constructor() { this.children = []; } addChild(c) { this.children.push(c); return c; } }
export class Markdown { constructor(text) { this.text = text; } }
export class Spacer { constructor(size) { this.size = size; } }
`,
);

writePackage(
  "@earendil-works/pi-ai",
  `export function StringEnum(values, options = {}) { return { type: "string", enum: values, ...options }; }
`,
);

writePackage("@earendil-works/pi-agent-core", "export {};\n");

writePackage(
  "typebox",
  `export const Type = {
  Object: (properties, options = {}) => ({ type: "object", properties, ...options }),
  String: (options = {}) => ({ type: "string", ...options }),
  Boolean: (options = {}) => ({ type: "boolean", ...options }),
  Optional: (schema) => ({ ...schema, optional: true }),
  Array: (items, options = {}) => ({ type: "array", items, ...options }),
};
`,
);

let loaded = null;
async function modules() {
  if (!loaded) {
    const load = (file) => import(pathToFileURL(join(pkg, file)).href);
    loaded = {
      format: await load("format.ts"),
      formatToolCall: await load("format-tool-call.ts"),
      output: await load("output.ts"),
      details: await load("details.ts"),
      execute: await load("execute.ts"),
      gate: await load("gate.ts"),
      concurrency: await load("concurrency.ts"),
      limits: await load("limits.ts"),
      renderCall: await load("render-call.ts"),
      renderResult: await load("render-result.ts"),
      renderSingle: await load("render-single.ts"),
      index: await load("index.ts"),
    };
  }
  return loaded;
}

const usage = { input: 1200, output: 340, cacheRead: 50, cacheWrite: 0, cost: 0.0123, contextTokens: 1500, turns: 2 };
const theme = { fg: (_color, text) => text, bold: (text) => text };

function single(over = {}) {
  return {
    agent: "a1",
    agentSource: "user",
    task: "do it",
    exitCode: 0,
    messages: [],
    stderr: "",
    usage,
    model: "p/m",
    ...over,
  };
}

const textMessage = (text) => ({ role: "assistant", content: [{ type: "text", text }] });
const toolMessage = (...names) => ({
  role: "assistant",
  content: names.map((name) => ({ type: "toolCall", name, arguments: { command: "ls -la" } })),
});

const detailsFor = (mode, results) => ({ mode, agentScope: "user", projectAgentsDir: null, results });

function flat(node) {
  if (typeof node === "string") return [node];
  if (!node) return [];
  if (node.text != null) return [node.text];
  if (Array.isArray(node.children)) return node.children.flatMap(flat);
  return [];
}

const rendered = (node) => flat(node).join("\n");

test("format: token scales, usage parts, and one call line per known tool", { skip: stripSkip }, async () => {
  const { format, formatToolCall } = await modules();
  const savedHome = process.env.HOME;
  process.env.HOME = home;
  try {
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
    toolMessage("bash"),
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
  const makeCtx = (answer) => ({
    hasUI: true,
    isProjectTrusted: () => false,
    ui: { confirm: async (title, body) => (asked.push({ title, body }), answer) },
  });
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
  const ok = single({ messages: [toolMessage("bash", "read"), textMessage("final output")] });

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
  index.default({ registerTool: (definition) => registered.push(definition) });

  assert.equal(registered.length, 1);
  const tool = registered[0];
  assert.equal(tool.name, "subagent");
  assert.equal(tool.label, "Subagent");
  assert.equal(
    tool.description,
    `Delegate tasks to specialized subagents with isolated context. Modes: single (agent + task), parallel (tasks array), chain (sequential with {previous} placeholder). Default agent scope is "user" (from ${join(home, "agents")}). To enable project-local agents in .pi/agents, set agentScope: "both" (or "project").`,
  );
  assert.deepEqual(Object.keys(tool.parameters.properties), [
    "agent",
    "task",
    "tasks",
    "chain",
    "agentScope",
    "confirmProjectAgents",
    "cwd",
  ]);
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

test("concurrency: the parallel worker pool preserves order and never exceeds its limit", { skip: stripSkip }, async () => {
  const { concurrency } = await modules();
  let inFlight = 0;
  let peak = 0;
  const out = await concurrency.mapWithConcurrencyLimit([1, 2, 3, 4, 5, 6], 2, async (n) => {
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    await new Promise((r) => setTimeout(r, 5));
    inFlight -= 1;
    return n * 2;
  });
  assert.deepEqual(out, [2, 4, 6, 8, 10, 12]);
  assert.ok(peak <= 2, `peak concurrency ${peak} exceeded the limit`);
  assert.deepEqual(await concurrency.mapWithConcurrencyLimit([], 4, async () => 1), []);
});

test.after(() => rmSync(box, { recursive: true, force: true }));
