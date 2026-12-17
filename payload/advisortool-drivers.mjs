/**
 * pi/event/command drivers for the advisortool family: registered() (the
 * extension registered against a recording pi, usage entries included),
 * callTool, the before_agent_start section pump, commandContext (the
 * ui.select/notify recorder), runCommand, the session_start pump, and
 * withSessionDir.
 */

import { join } from "node:path";
import assert from "node:assert/strict";
import { box, modules } from "./advisortool-helpers.mjs";
import { fakeEvents, listRegistry } from "./advisortool-registries.mjs";

delete process.env.PI_CODING_AGENT_SESSION_DIR;

export const registered = async (piOverrides = {}) => {
	const m = await modules();
	const tools = [];
	const commands = new Map();
	const events = [];
	const calls = { models: [], thinking: [], tools: [] };
	const usage = [];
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
		appendUsage: piOverrides.appendUsage ?? ((record) => usage.push(record)),
	};
	assert(typeof pi.registerTool === "function" && typeof pi.setActiveTools === "function" && typeof pi.setModel === "function" && typeof pi.setThinkingLevel === "function", `the extension drives the recording pi through registerTool, setActiveTools, setModel and setThinkingLevel across a dynamic module boundary no static reference can see, and the stub surface is asserted here so a dropped method fails at registration instead of inside the extension`);
	m.default(pi);
	assert(tools.length > 0, `registering the shipped advisor extension against the recording pi yielded no tools, and every test in this family calls tools[0] — an extension that registered nothing fails inside the extension instead of here, under a message about the tool call`);
	assert(commands.size > 0, `registering the shipped advisor extension yielded no commands, and the picker tests open the model command by name — a command that never registered reads as a registration that vanished`);
	assert(events.every(([event]) => typeof event === "string" && event.length > 0), `the recording pi collected ${JSON.stringify(events.map(([event]) => event))} as event names, and the drivers find a handler by that exact name — an unnamed subscription is one the pumps can never reach`);
	return { tools, commands, events, pi, calls, usage, m };
};

export const callTool = async (tool, params, ctx) => {
	assert(typeof tool?.execute === "function", `callTool was handed ${typeof tool} rather than a tool with an execute, and the tests reach it as tools[0] — a hole in the registration then surfaces as a TypeError from inside the extension`);
	assert(typeof params === "object" && params !== null, `callTool was handed ${JSON.stringify(params)} as the tool's params, and the extension validates them against its schema — a non-object is rejected by that schema, so the test fails on validation rather than on the behaviour it is about`);
	return tool.execute("call-1", params, undefined, undefined, ctx);
};

export const runSectionHandler = async (events) => {
	assert(Array.isArray(events) && events.some(([event]) => event === "before_agent_start"), `the recording pi subscribed to no before_agent_start (${JSON.stringify(events.map(([event]) => event))}), and this pump destructures the handler out of that list — the section it reports on was never wired up`);
	const [, handler] = events.find(([event]) => event === "before_agent_start");
	assert(typeof handler === "function", `the before_agent_start subscription holds ${typeof handler} rather than a handler, and the pump calls it with the section options — a non-callable reads as a section the extension never saw`);
	const sections = { advisor_invocation_settings: "stale" };
	handler({ systemPromptOptions: { sections } });
	return sections;
};

export const commandContext = ({ registry = listRegistry(), picks = [], hasUI = true, model } = {}) => {
	assert(Array.isArray(picks), `commandContext was handed ${JSON.stringify(picks)} as the picker's queued picks, and select() reads them by index — a non-array answers every prompt with undefined, so the command runs with no pick and reports the wrong model`);
	const notifications = [];
	const prompts = [];
	let index = 0;
	const ctx = {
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
	};
	assert(typeof ctx.ui.select === "function", `commandContext built a ctx whose ui has no select, and the advisor command picks its model through it — the command then throws deep inside the extension instead of at the fake`);
	assert(typeof ctx.ui.notify === "function", `commandContext built a ctx whose ui has no notify, and every outcome the command reports arrives through it — the notification the test asserts on is then never pushed onto the recorded list`);
	return { notifications, prompts, ctx };
};

export const runCommand = async (commands, ctx) => {
	const command = commands.get("advisor-models");
	assert(command !== undefined, `runCommand was handed a registry with no advisor-models command (${JSON.stringify([...commands.keys()])}), and the picker tests reach the command by that name — a missing command reads as a TypeError off undefined`);
	assert(typeof command?.handler === "function", `the advisor-models command holds ${typeof command?.handler} rather than a handler, and this pump calls it with the recording ctx — a command that registered nothing callable runs no picker at all`);
	return command.handler("", ctx);
};

export const runSessionStart = async (events, ctx, reason) => {
	assert(Array.isArray(events) && events.some(([event]) => event === "session_start"), `the recording pi subscribed to no session_start (${JSON.stringify(events.map(([event]) => event))}), and this pump destructures the handler out of that list — the session the test starts was never wired up`);
	const [, handler] = events.find(([event]) => event === "session_start");
	assert(typeof handler === "function", `the session_start subscription holds ${typeof handler} rather than a handler, and the pump awaits it with the session context — a non-callable start runs no session setup`);
	await handler({ reason }, ctx);
};

export const withSessionDir = async (sandcastle, run) => {
	assert(typeof sandcastle === "string" && sandcastle.length > 0, `withSessionDir was handed ${JSON.stringify(sandcastle)} as the sandbox root, and join("", "pi-sessions") is a relative path — the extension then reads and writes session dirs under whatever the test's cwd happens to be`);
	assert(typeof run === "function", `withSessionDir was handed ${typeof run} to run inside the session dir, and the whole point of the wrapper is that the run happens under it — nothing runs and the env is set and cleared for no reason`);
	const previous = process.env.PI_CODING_AGENT_SESSION_DIR;
	process.env.PI_CODING_AGENT_SESSION_DIR = join(sandcastle, "pi-sessions");
	try {
		await run();
	} finally {
		if (previous === undefined) delete process.env.PI_CODING_AGENT_SESSION_DIR;
		else process.env.PI_CODING_AGENT_SESSION_DIR = previous;
	}
	assert(previous === undefined ? process.env.PI_CODING_AGENT_SESSION_DIR === undefined : process.env.PI_CODING_AGENT_SESSION_DIR === previous, `withSessionDir left ${JSON.stringify(process.env.PI_CODING_AGENT_SESSION_DIR)} behind where the session was ${JSON.stringify(previous)}, and the tests run back to back in one process — the next test reads the previous test's session dir`);
};

