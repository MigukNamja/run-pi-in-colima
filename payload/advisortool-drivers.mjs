/**
 * pi/event/command drivers for the advisortool family: registered() (the
 * extension registered against a recording pi, usage entries included),
 * callTool, the before_agent_start section pump, commandContext (the
 * ui.select/notify recorder), runCommand, the session_start pump, and
 * withSessionDir.
 */

import { join } from "node:path";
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
	m.default(pi);
	return { tools, commands, events, pi, calls, usage, m };
};

export const callTool = async (tool, params, ctx) => tool.execute("call-1", params, undefined, undefined, ctx);

export const runSectionHandler = async (events) => {
	const [, handler] = events.find(([event]) => event === "before_agent_start");
	const sections = { advisor_invocation_settings: "stale" };
	handler({ systemPromptOptions: { sections } });
	return sections;
};

export const commandContext = ({ registry = listRegistry(), picks = [], hasUI = true, model } = {}) => {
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

export const runCommand = async (commands, ctx) => commands.get("advisor-models").handler("", ctx);

export const runSessionStart = async (events, ctx, reason) => {
	const [, handler] = events.find(([event]) => event === "session_start");
	await handler({ reason }, ctx);
};

export const withSessionDir = async (sandcastle, run) => {
	const previous = process.env.PI_CODING_AGENT_SESSION_DIR;
	process.env.PI_CODING_AGENT_SESSION_DIR = join(sandcastle, "pi-sessions");
	try {
		await run();
	} finally {
		if (previous === undefined) delete process.env.PI_CODING_AGENT_SESSION_DIR;
		else process.env.PI_CODING_AGENT_SESSION_DIR = previous;
	}
};

