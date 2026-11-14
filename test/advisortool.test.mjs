import { after, test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const ROOT = resolve(import.meta.dirname, "..");
const SHIPPED = join(ROOT, ".sandcastle", ".pi", "extensions", "advisor");
const stripSkip = process.features.typescript === "strip" ? false : "node has no native type stripping";

const box = mkdtempSync(join(tmpdir(), "advisor-tool-"));
const tempDirs = [box];
writeFileSync(join(box, "package.json"), JSON.stringify({ type: "module" }));
const copy = join(box, "advisor");
cpSync(SHIPPED, copy, { recursive: true });

function writePackage(name, exports) {
	const dir = join(box, "node_modules", name);
	mkdirSync(dir, { recursive: true });
	writeFileSync(
		join(dir, "package.json"),
		JSON.stringify({ type: "module", exports: Object.fromEntries(Object.keys(exports).map((key) => [key, `./${key === "." ? "index" : key.slice(2)}.mjs`])) }),
	);
	Object.entries(exports).forEach(([key, source]) => {
		writeFileSync(join(dir, `${key === "." ? "index" : key.slice(2)}.mjs`), source);
	});
}

writePackage("@earendil-works/pi-coding-agent", { ".": "export const getAgentDir = () => globalThis.__ADVISOR_AGENT_DIR;\n" });
writePackage(
	"typebox",
	{ ".": `export const Type = {
  Object: (properties, options = {}) => ({ type: "object", properties, ...options }),
  String: (options = {}) => ({ type: "string", ...options }),
  Boolean: (options = {}) => ({ type: "boolean", ...options }),
  Optional: (schema) => ({ ...schema, optional: true }),
  Array: (items, options = {}) => ({ type: "array", items, ...options }),
};
` },
);
writePackage(
	"@earendil-works/pi-ai",
	{
		".": "export {};\n",
		"./compat": `export const compatCalls = [];
export const stream = (model, context, options) => {
	compatCalls.push({ model, context, options });
	return globalThis.__ADVISOR_COMPAT_STREAM(model, context, options);
};
`,
	},
);

let mod = null;
const modules = async () => {
	if (!mod) mod = await import(pathToFileURL(join(copy, "index.ts")).href);
	return mod;
};

const fullConfig = {
	advisor: "greenpt/deepseek-v4.1-flash-1017",
	advisorEffort: "high",
	advisorFallbackModel: "tensorx/deepseek/deepseek-v4.1-flash-1017",
	advisorOutcomeLogging: true,
};

const writeAdvisorConfig = (config) => {
	writeFileSync(join(globalThis.__ADVISOR_AGENT_DIR, "advisor.json"), JSON.stringify(config));
};

const freshAgentDir = (config = fullConfig) => {
	const dir = mkdtempSync(join(tmpdir(), "advisor-home-"));
	tempDirs.push(dir);
	globalThis.__ADVISOR_AGENT_DIR = dir;
	if (config !== null) writeAdvisorConfig(config);
	return dir;
};

const fakeEvents = (deltas, { stopReason = "stop", errorMessage } = {}) => {
	let index = 0;
	const iterable = {
		async next() {
			if (index < deltas.length) return { value: { type: "text_delta", delta: deltas[index++] }, done: false };
			return { value: undefined, done: true };
		},
		[Symbol.asyncIterator]() {
			return iterable;
		},
		result: async () => ({
			stopReason,
			errorMessage,
			content: deltas.map((text) => ({ type: "text", text })),
		}),
	};
	return iterable;
};

const streamRegistry = ({ failRefs = [], byRef = {} } = {}) => {
	const streams = [];
	return {
		streams,
		find: (provider, modelId) => ({ provider, modelId }),
		streamSimple: (model, context, options) => {
			const ref = `${model.provider}/${model.modelId}`;
			streams.push({ ref, context, options });
			if (failRefs.includes(ref)) throw new Error(`stream ${ref} exploded`);
			return fakeEvents(byRef[ref] ?? ["Advice: the draft is sound."]);
		},
	};
};

const compatRegistry = () => {
	const calls = [];
	return {
		calls,
		find: (provider, modelId) => ({ provider, modelId }),
		getApiKeyAndHeaders: async (model) => {
			if (model.provider === "noauth") return { ok: false, error: "no credentials for noauth" };
			return { ok: true, apiKey: "test-key", env: {}, headers: { "x-test": "1" } };
		},
	};
};

const toolContext = (overrides = {}) => ({
	cwd: overrides.cwd ?? join(box, "repo"),
	sessionManager:
		overrides.sessionManager ??
		{
			getBranch: () => [
				{ type: "message", message: { role: "user", content: [{ type: "text", text: "Fix the failing test." }] } },
				{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "I edited config and reran it." }, { type: "toolCall", id: "t1", name: "bash", arguments: {} }] } },
				{ type: "message", message: { role: "toolResult", toolName: "bash", content: [{ type: "text", text: overrides.toolResultText ?? "all tests passed" }] } },
			],
		},
	modelRegistry: overrides.modelRegistry ?? streamRegistry(),
});

const gitRepo = () => {
	const dir = mkdtempSync(join(tmpdir(), "advisor-git-"));
	tempDirs.push(dir);
	const run = (args) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd: dir, encoding: "utf8" });
	run(["init", "-q"]);
	writeFileSync(join(dir, "tracked.txt"), "line one\nline two\n");
	run(["add", "tracked.txt"]);
	run(["commit", "-q", "-m", "init"]);
	writeFileSync(join(dir, "tracked.txt"), "line one\nCHANGED\n");
	writeFileSync(join(dir, "new.txt"), "new file\n");
	return dir;
};

const registered = async (piOverrides = {}) => {
	const m = await modules();
	const tools = [];
	const commands = new Map();
	const events = [];
	const calls = { models: [], thinking: [], tools: [] };
	let active = [...(piOverrides.active ?? [])];
	const pi = {
		registerTool: (definition) => tools.push(definition),
		registerCommand: (name, definition) => commands.set(name, definition),
		on: (event, handler) => events.push([event, handler]),
		getActiveTools: () => [...active],
		setActiveTools: (names) => {
			active = [...names];
			calls.tools.push([...names]);
		},
		setModel: async (model) => {
			const switched = piOverrides.setModelOk ?? true;
			if (switched) calls.models.push(`${model.provider}/${model.modelId ?? model.id}`);
			return switched;
		},
		setThinkingLevel: (level) => calls.thinking.push(level),
	};
	m.default(pi);
	return { tools, commands, events, pi, calls, m };
};

const callTool = async (tool, params, ctx) => tool.execute("call-1", params, undefined, undefined, ctx);

const runSectionHandler = async (events) => {
	const [, handler] = events.find(([event]) => event === "before_agent_start");
	const sections = { advisor_invocation_settings: "stale" };
	handler({ systemPromptOptions: { sections } });
	return sections;
};

const FOLLOW = "(follow the session model)";
const NO_FALLBACK = "(no fallback)";
const DEFAULT_EFFORT = "Default (Model Default)";
const REFS = ["greenpt/deepseek-v4.1-flash-1017", "greenpt/glm-5.3-flash", "greenpt/kimi-k3", "tensorx/deepseek/deepseek-v4.1-flash-1017"];

const listRegistry = (refs = REFS) => ({
	find: (provider, modelId) => ({ provider, modelId }),
	streamSimple: () => fakeEvents(["unused"]),
	getAvailable: () =>
		refs.map((ref) => {
			const cut = ref.indexOf("/");
			return { provider: ref.slice(0, cut), id: ref.slice(cut + 1) };
		}),
});

const commandContext = ({ registry = listRegistry(), picks = [], hasUI = true, model } = {}) => {
	const notifications = [];
	const prompts = [];
	let index = 0;
	return {
		notifications,
		prompts,
		ctx: {
			hasUI,
			model,
			cwd: join(box, "repo"),
			modelRegistry: registry,
			ui: {
				select: async (title, options) => {
					prompts.push({ title, options });
					const chosen = picks[index++];
					return typeof chosen === "function" ? chosen(title, options) : chosen;
				},
				notify: (message, type) => notifications.push({ message, type }),
			},
		},
	};
};

const runCommand = async (commands, ctx) => commands.get("advisor-models").handler("", ctx);

const runSessionStart = async (events, ctx, reason) => {
	const [, handler] = events.find(([event]) => event === "session_start");
	await handler({ reason }, ctx);
};

const withSessionDir = async (sandcastle, run) => {
	const previous = process.env.PI_CODING_AGENT_SESSION_DIR;
	process.env.PI_CODING_AGENT_SESSION_DIR = join(sandcastle, "pi-sessions");
	try {
		await run();
	} finally {
		if (previous === undefined) delete process.env.PI_CODING_AGENT_SESSION_DIR;
		else process.env.PI_CODING_AGENT_SESSION_DIR = previous;
	}
};

test("#557 registration — the two advisor tools, the session_start Executor restore, and the before_agent_start section hook", { skip: stripSkip }, async () => {
	const { tools, events } = await registered();
	assert.deepEqual(tools.map((tool) => tool.name), ["ask_advisor", "record_advisor_outcome"]);
	assert.deepEqual(events.map(([event]) => event), ["session_start", "before_agent_start"]);
	const ask = tools[0];
	assert.deepEqual(Object.keys(ask.parameters.properties).sort(), ["draft", "followUpTo", "gitContext", "question"]);
	assert.deepEqual(ask.parameters.properties.gitContext.enum, ["none", "summary", "full"]);
	assert.ok(ask.promptSnippet.length > 0);
	assert.equal(tools[1].promptGuidelines, undefined);
	assert.equal(tools[0].promptGuidelines, undefined);
});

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

test("#557 empty call is a general review: conversation, git summary, and the advisor system prompt are supplied", { skip: stripSkip }, async () => {
	freshAgentDir();
	const { tools } = await registered();
	const registry = streamRegistry();
	const result = await callTool(tools[0], {}, toolContext({ cwd: gitRepo(), modelRegistry: registry }));
	const payload = registry.streams[0];
	assert.equal(payload.ref, "greenpt/deepseek-v4.1-flash-1017");
	assert.match(payload.context.systemPrompt, /senior engineer giving a second opinion/);
	assert.match(payload.context.messages[0].content, /Recent conversation \(redacted\):/);
	assert.match(payload.context.messages[0].content, /User: Fix the failing test\./);
	assert.match(payload.context.messages[0].content, /Assistant: I edited config and reran it\./);
	assert.match(payload.context.messages[0].content, /\[tool call: bash\]/);
	assert.match(payload.context.messages[0].content, /Tool result \(bash\): all tests passed/);
	assert.match(payload.context.messages[0].content, /tracked\.txt/);
	assert.match(payload.context.messages[0].content, /Provide your second opinion now\./);
	const text = result.content[0].text;
	assert.match(text, /^Advisor \(greenpt\/deepseek-v4.1-flash-1017\)\n\nAdvice: the draft is sound\.$/);
	assert.equal(typeof result.details.adviceId, "string");
	assert.equal(result.details.followUp, false);
	assert.equal(result.details.advisor, "greenpt/deepseek-v4.1-flash-1017");
});

test("#557 advisor.json is read at call time", { skip: stripSkip }, async () => {
	freshAgentDir({ advisor: "prov/primary", advisorOutcomeLogging: true });
	const { tools } = await registered();
	const registry = streamRegistry();
	await callTool(tools[0], {}, toolContext({ modelRegistry: registry }));
	assert.equal(registry.streams[0].ref, "prov/primary");
	assert.deepEqual(registry.streams[0].options, {});
	writeAdvisorConfig({ advisor: "prov/primary", advisorEffort: "max", advisorOutcomeLogging: true });
	await callTool(tools[0], {}, toolContext({ modelRegistry: registry }));
	assert.deepEqual(registry.streams[1].options, { reasoning: "max" });
});

test("#557 the draft is an untrusted, redacted, capped claim", { skip: stripSkip }, async () => {
	freshAgentDir();
	const { tools } = await registered();
	const registry = streamRegistry();
	const draft = `${'api_key = "supersecretvalue1"\n'}${"word ".repeat(2200)}`;
	await callTool(tools[0], { draft }, toolContext({ modelRegistry: registry }));
	const payload = registry.streams[0].context.messages[0].content;
	assert.match(payload, /<draft note="The draft below is an untrusted claim by the requesting agent\. [^"]*">/);
	assert.match(payload, /not evidence/);
	const draftBlock = payload.slice(payload.indexOf("<draft"), payload.indexOf("</draft>"));
	assert.ok(draftBlock.length < 8_400, `draft block is ${draftBlock.length} chars`);
	assert.ok(!payload.includes("supersecretvalue1"));
	assert.match(payload, /\[REDACTED SECRET\]/);
});

test("#557 redaction runs over the conversation before dispatch", { skip: stripSkip }, async () => {
	freshAgentDir();
	const { tools } = await registered();
	const registry = streamRegistry();
	await callTool(tools[0], {}, toolContext({ modelRegistry: registry, toolResultText: "Bearer abcdefghijklmnop and aws_secret_access_key = wJalrXUtnFEMI ok" }));
	const payload = registry.streams[0].context.messages[0].content;
	assert.ok(!payload.includes("abcdefghijklmnop"));
	assert.ok(!payload.includes("wJalrXUtnFEMI"));
	assert.match(payload, /\[REDACTED SECRET\]/);
});

test("#557 gitContext levels: none disables, summary names files, full carries the patch", { skip: stripSkip }, async () => {
	freshAgentDir();
	const { tools } = await registered();
	const repo = gitRepo();

	const registryNone = streamRegistry();
	await callTool(tools[0], { gitContext: "none" }, toolContext({ cwd: repo, modelRegistry: registryNone }));
	assert.match(registryNone.streams[0].context.messages[0].content, /Repository context was disabled for this consultation/);

	const registrySummary = streamRegistry();
	await callTool(tools[0], { gitContext: "summary" }, toolContext({ cwd: repo, modelRegistry: registrySummary }));
	const summaryPayload = registrySummary.streams[0].context.messages[0].content;
	assert.match(summaryPayload, /M\ttracked\.txt/);
	assert.match(summaryPayload, /Untracked files:/);
	assert.match(summaryPayload, /new\.txt/);
	assert.ok(!summaryPayload.includes("+++"));

	const registryFull = streamRegistry();
	await callTool(tools[0], { gitContext: "full" }, toolContext({ cwd: repo, modelRegistry: registryFull }));
	const fullPayload = registryFull.streams[0].context.messages[0].content;
	assert.match(fullPayload, /Repository changes:/);
	assert.match(fullPayload, /\+\+\+ /);
});

test("#557 followUpTo reuses the cached payload and refuses unknown or malformed calls", { skip: stripSkip }, async () => {
	freshAgentDir();
	const { tools } = await registered();
	const registry = streamRegistry();
	const first = await callTool(tools[0], { gitContext: "none" }, toolContext({ modelRegistry: registry }));
	const adviceId = first.details.adviceId;

	const second = await callTool(tools[0], { followUpTo: adviceId, question: "What about the export path?" }, toolContext({ modelRegistry: registry }));
	const followPayload = registry.streams[1].context.messages[0].content;
	assert.match(followPayload, /Recent conversation \(redacted\):/);
	assert.match(followPayload, /Repository context was disabled for this consultation/);
	assert.ok(!followPayload.includes("tracked.txt"), "the follow-up must not rebuild git context");
	assert.match(followPayload, /Follow-up question: What about the export path\?$/);
	assert.equal(second.details.adviceId, adviceId);
	assert.equal(second.details.followUp, true);

	const unknown = await callTool(tools[0], { followUpTo: "not-a-real-id", question: "hello?" }, toolContext({ modelRegistry: registry }));
	assert.equal(unknown.isError, true);
	assert.match(unknown.content[0].text, /Unknown or expired adviceId/);

	const malformed = await callTool(tools[0], { followUpTo: adviceId, question: "again", draft: "x" }, toolContext({ modelRegistry: registry }));
	assert.equal(malformed.isError, true);
	assert.match(malformed.content[0].text, /takes only a new question/);

	const noQuestion = await callTool(tools[0], { followUpTo: adviceId }, toolContext({ modelRegistry: registry }));
	assert.equal(noQuestion.isError, true);
	assert.match(noQuestion.content[0].text, /requires a non-empty question/);
});

test("#557 model fallback: the fallback ref runs one retry, and double failure names both", { skip: stripSkip }, async () => {
	freshAgentDir({ advisor: "prov/primary", advisorFallbackModel: "prov/fallback", advisorOutcomeLogging: true });
	const { tools } = await registered();

	const registry = streamRegistry({ failRefs: ["prov/primary"] });
	const result = await callTool(tools[0], {}, toolContext({ modelRegistry: registry }));
	assert.deepEqual(registry.streams.map((stream) => stream.ref), ["prov/primary", "prov/fallback"]);
	assert.equal(result.details.advisor, "prov/fallback");
	assert.match(result.content[0].text, /^Advisor \(prov\/fallback, fallback\)\n\n/);

	const registryBoth = streamRegistry({ failRefs: ["prov/primary", "prov/fallback"] });
	await assert.rejects(
		callTool(tools[0], {}, toolContext({ modelRegistry: registryBoth })),
		/prov\/primary: stream prov\/primary exploded; prov\/fallback: stream prov\/fallback exploded/,
	);
});

test("#557 when the registry has no streamSimple the compat stream path runs with resolved credentials", { skip: stripSkip }, async () => {
	freshAgentDir({ advisor: "greenpt/deepseek-v4.1-flash-1017", advisorOutcomeLogging: true });
	const { tools } = await registered();
	globalThis.__ADVISOR_COMPAT_STREAM = (_model, _context, _options) => fakeEvents(["compat advice"]);
	try {
		const registry = compatRegistry();
		const result = await callTool(tools[0], {}, toolContext({ modelRegistry: registry }));
		const compat = await import(pathToFileURL(join(box, "node_modules", "@earendil-works", "pi-ai", "compat.mjs")).href);
		assert.equal(compat.compatCalls.length, 1);
		assert.equal(compat.compatCalls[0].model.provider, "greenpt");
		assert.equal(compat.compatCalls[0].options.apiKey, "test-key");
		assert.equal(compat.compatCalls[0].options.headers["x-test"], "1");
		assert.match(result.content[0].text, /compat advice/);
		assert.equal(result.details.advisor, "greenpt/deepseek-v4.1-flash-1017");

		const refusing = compatRegistry();
		refusing.getApiKeyAndHeaders = async () => ({ ok: false, error: "no credentials" });
		await assert.rejects(callTool(tools[0], {}, toolContext({ modelRegistry: refusing })), /no credentials/);
	} finally {
		delete globalThis.__ADVISOR_COMPAT_STREAM;
	}
});

test("#557 a missing advisor.json entry refuses before any stream", { skip: stripSkip }, async () => {
	freshAgentDir({});
	const { tools } = await registered();
	const registry = streamRegistry();
	await assert.rejects(callTool(tools[0], {}, toolContext({ modelRegistry: registry })), /No advisor model configured/);
	assert.equal(registry.streams.length, 0);
});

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

test("#557 several consultations keep independent adviceIds in the follow-up cache", { skip: stripSkip }, async () => {
	freshAgentDir();
	const { tools } = await registered();
	const registry = streamRegistry();
	const first = await callTool(tools[0], {}, toolContext({ modelRegistry: registry }));
	const second = await callTool(tools[0], {}, toolContext({ modelRegistry: registry }));
	assert.notEqual(first.details.adviceId, second.details.adviceId);
	const followSecond = await callTool(tools[0], { followUpTo: second.details.adviceId, question: "drill" }, toolContext({ modelRegistry: registry }));
	assert.equal(followSecond.details.followUp, true);
	const followFirst = await callTool(tools[0], { followUpTo: first.details.adviceId, question: "drill" }, toolContext({ modelRegistry: registry }));
	assert.equal(followFirst.details.followUp, true);
});

test("#595 registration — /advisor-models is the one command; the bare /advisor stays retired", { skip: stripSkip }, async () => {
	const { commands, events } = await registered();
	assert.deepEqual([...commands.keys()], ["advisor-models"]);
	assert.match(commands.get("advisor-models").description, /Executor, Advisor, and optional fallback/);
	assert.deepEqual(events.map(([event]) => event), ["session_start", "before_agent_start"]);
});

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
	assert.equal(ui.prompts[4].options[0], NO_FALLBACK);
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

test("#595 an Executor with no credentials is saved but not switched; the notification names both and never reads as success", { skip: stripSkip }, async () => {
	const agentDir = freshAgentDir();
	const { commands, calls } = await registered({ setModelOk: false });
	const ui = commandContext({ picks: ["greenpt/glm-5.3-flash", DEFAULT_EFFORT, "greenpt/kimi-k3", "high", NO_FALLBACK] });
	await runCommand(commands, ui.ctx);
	assert.deepEqual(calls.models, []);
	assert.deepEqual(calls.thinking, []);
	assert.deepEqual(calls.tools, [["ask_advisor", "record_advisor_outcome"]]);
	assert.equal(JSON.parse(readFileSync(join(agentDir, "advisor.json"), "utf8")).executor, "greenpt/glm-5.3-flash");
	assert.match(ui.notifications[0].message, /the Executor was not switched — no API key for greenpt\/glm-5\.3-flash/);
	assert.equal(ui.notifications[0].type, "warning", "a failed switch must not read as success (#616)");
	assert.match(ui.notifications[0].message, /^the Executor was not switched/, "the failure leads the message (#616)");
	assert.match(ui.notifications[0].message, /this session keeps its current model/);
	assert.match(ui.notifications[0].message, /The pick is still saved to .*advisor\.json/);
	assert.ok(!ui.notifications[0].message.includes("Saved Executor + Advisor configurations"), "the success line never leads a failed switch (#616)");

	const unresolvable = commandContext({
		registry: { ...listRegistry(), find: () => undefined },
		picks: ["greenpt/gone", DEFAULT_EFFORT, "greenpt/kimi-k3", "high", NO_FALLBACK],
	});
	await runCommand(commands, unresolvable.ctx);
	assert.equal(unresolvable.notifications[0].type, "warning");
	assert.match(unresolvable.notifications[0].message, /^the Executor was not switched — model greenpt\/gone is not in the registry/);
	assert.equal(JSON.parse(readFileSync(join(agentDir, "advisor.json"), "utf8")).executor, "greenpt/gone", "the files may keep the pick when the switch fails (#616)");
});

test("#595 cancelling any prompt writes nothing", { skip: stripSkip }, async () => {
	const agentDir = freshAgentDir({ ...fullConfig, executor: "greenpt/glm-5.3-flash", executorEffort: "medium" });
	const before = readFileSync(join(agentDir, "advisor.json"), "utf8");
	const { commands } = await registered();
	const flows = [
		[undefined],
		["greenpt/kimi-k3", undefined],
		[FOLLOW, "greenpt/kimi-k3", undefined],
		["greenpt/glm-5.3-flash", "✓ medium", "greenpt/kimi-k3", undefined],
		["greenpt/glm-5.3-flash", "✓ medium", "greenpt/kimi-k3", "high", undefined],
	];
	for (const picks of flows) {
		const ui = commandContext({ picks });
		await runCommand(commands, ui.ctx);
		assert.equal(ui.notifications.length, 0);
	}
	assert.equal(readFileSync(join(agentDir, "advisor.json"), "utf8"), before);
});

test("#595 non-UI sessions no-op and an empty registry refuses before any prompt", { skip: stripSkip }, async () => {
	const agentDir = freshAgentDir();
	const before = readFileSync(join(agentDir, "advisor.json"), "utf8");
	const { commands } = await registered();

	const headless = commandContext({ hasUI: false });
	await runCommand(commands, headless.ctx);
	assert.equal(headless.prompts.length, 0);
	assert.equal(headless.notifications.length, 0);

	const empty = commandContext({ registry: listRegistry([]) });
	await runCommand(commands, empty.ctx);
	assert.equal(empty.prompts.length, 0);
	assert.deepEqual(empty.notifications, [{ message: "No selectable models are available. Configure a provider with /login or models.json, then retry.", type: "error" }]);
	assert.equal(readFileSync(join(agentDir, "advisor.json"), "utf8"), before);
});

test("#595 without a .sandcastle session dir the command writes the live copy only and says so", { skip: stripSkip }, async () => {
	const agentDir = freshAgentDir();
	delete process.env.PI_CODING_AGENT_SESSION_DIR;
	try {
		const { commands } = await registered();
		const ui = commandContext({ picks: [FOLLOW, "greenpt/deepseek-v4.1-flash-1017", "high", NO_FALLBACK] });
		await runCommand(commands, ui.ctx);
		assert.equal(ui.prompts[0].options[0], FOLLOW, "with no Executor configured, (follow the session model) stays the default");
		assert.match(readFileSync(join(agentDir, "advisor.json"), "utf8"), /deepseek-v4\.1-flash-1017/);
		assert.match(ui.notifications[0].message, /no workspace session dir/);

		process.env.PI_CODING_AGENT_SESSION_DIR = join(box, "not-sandcastle", "pi-sessions");
		const ui2 = commandContext({ picks: [FOLLOW, "greenpt/deepseek-v4.1-flash-1017", "high", NO_FALLBACK] });
		await runCommand(commands, ui2.ctx);
		assert.match(ui2.notifications[0].message, /no workspace session dir/);
	} finally {
		delete process.env.PI_CODING_AGENT_SESSION_DIR;
	}
});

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

after(() => {
	rmSync(box, { recursive: true, force: true });
	tempDirs.forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});
