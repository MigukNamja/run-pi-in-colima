import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { cpTree } from "../harness/lib/cptree.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const SHIPPED = join(ROOT, ".sandcastle", ".pi", "extensions", "ask-user-question.ts");
const stripSkip = process.features.typescript === "strip" ? false : "node has no native type stripping";

const box = mkdtempSync(join(tmpdir(), "ask-user-question-"));
writeFileSync(join(box, "package.json"), JSON.stringify({ type: "module" }));
const copy = join(box, "ask-user-question.ts");

function writePackage(name, source) {
	const dir = join(box, "node_modules", name);
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module", main: "index.mjs", exports: { ".": "./index.mjs" } }));
	writeFileSync(join(dir, "index.mjs"), source);
}

writePackage("@earendil-works/pi-coding-agent", "export {};\n");
writePackage("@earendil-works/pi-tui", "export class Text { constructor(text, a, b) { this.text = text; this.a = a; this.b = b; } }\n");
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

cpTree(SHIPPED, copy);

let mod = null;
const modules = async () => {
	if (!mod) mod = await import(pathToFileURL(copy).href);
	return mod;
};

const register = async (piOverrides = {}) => {
	const m = await modules();
	const registered = [];
	const events = [];
	const pi = {
		registerTool: (d) => registered.push(d),
		on: (ev, fn) => events.push([ev, fn]),
		getActiveTools: () => [...(piOverrides.active ?? [])],
		setActiveTools: (next) => {
			piOverrides.active = next;
		},
		...piOverrides.hooks,
	};
	assert.equal(typeof pi.registerTool, "function", "the extension calls pi.registerTool across a dynamic module boundary no static reference can see, and the stub surface is asserted here so a dropped method fails at registration instead of inside the extension");
	assert.equal(typeof pi.setActiveTools, "function", "the extension calls pi.setActiveTools across a dynamic module boundary no static reference can see, and the stub surface is asserted here so a dropped method fails at registration instead of inside the extension");
	m.default(pi);
	return { registered, events, pi };
};

const q = (over = {}) => ({
	question: "Proceed?",
	header: "Proceed",
	options: [
		{ label: "Yes", description: "Do it." },
		{ label: "No", description: "Do not." },
	],
	...over,
});

const uiBomb = { select: async () => { throw new Error("select must never be reached"); }, input: async () => { throw new Error("input must never be reached"); } };
const uiQueue = (answers) => {
	const it = answers[Symbol.iterator]();
	return { select: async () => it.next().value, input: async () => it.next().value };
};

const bold = (s) => s;
const theme = { fg: (_k, s) => s, bold };

test("#556: registration — exactly one tool, named and exposed model-only, with the reconciler wired", async () => {
	await modules();
	const { registered, events } = await register();
	assert.equal(registered.length, 1, "the extension must register exactly one tool");
	const tool = registered[0];
	assert.equal(tool.name, "ask_user_question");
	assert.equal(tool.label, "Ask User Question");
	assert.equal(tool.exposure, "model-only");
	assert.deepEqual(events.map(([ev]) => ev), ["before_agent_start"], "the reconciler must be wired at registration time");
});

test("#556: registration — the tool carries its prompt snippet, its guidelines and all three handlers", async () => {
	await modules();
	const tool = (await register()).registered[0];
	assert.equal(tool.promptSnippet, "Ask the user up to 4 questions (2-4 options each) when requirements are ambiguous");
	assert.ok(Array.isArray(tool.promptGuidelines) && tool.promptGuidelines.length >= 1 && tool.promptGuidelines.every((g) => typeof g === "string"));
	assert.equal(typeof tool.execute, "function");
	assert.equal(typeof tool.renderCall, "function");
	assert.equal(typeof tool.renderResult, "function");
});

test("#556: registration — the questions parameter is an array capped at one to four", async () => {
	await modules();
	const params = (await register()).registered[0].parameters;
	assert.equal(params.type, "object");
	const questions = params.properties.questions;
	assert.equal(questions.type, "array");
	assert.equal(questions.minItems, 1, "at least one question");
	assert.equal(questions.maxItems, 4, "at most 4 questions");
});

test("#556: the serialized schema carries the enforced header bounds and the optional multiSelect row", async () => {
	await modules();
	const tool = (await register()).registered[0];
	const question = tool.parameters.properties.questions.items;
	assert.equal(question.properties.question.type, "string");
	assert.equal(question.properties.header.maxLength, 16);
	assert.equal(question.properties.header.description, "Short chip.");
	assert.equal(question.properties.multiSelect.type, "boolean");
	assert.ok(question.properties.multiSelect.optional, "multiSelect is optional");
	assert.ok(!("preview" in question.properties), "questions themselves never carried a preview");
});

test("#556: the serialized schema carries the bounded option rows and the ignored preview field", async () => {
	await modules();
	const tool = (await register()).registered[0];
	const options = tool.parameters.properties.questions.items.properties.options;
	assert.equal(options.type, "array");
	assert.equal(options.minItems, 2, "at least 2 options");
	assert.equal(options.maxItems, 4, "at most 4 options");
	const option = options.items;
	assert.equal(option.properties.label.maxLength, 60);
	assert.equal(option.properties.label.description, "1-5 words.");
	assert.equal(option.properties.description.type, "string", "every option carries a description");
	assert.ok(option.properties.preview, "the stale preview field must stay accepted");
	assert.equal(option.properties.preview.description, "Ignored.");
});

test("#556: bounds are enforced at execute — question/option counts, header/label lengths, duplicates", async () => {
	await modules();
	const tool = (await register()).registered[0];
	const run = (params) => tool.execute("id", params, undefined, undefined, { hasUI: true, ui: uiBomb });
	const cases = [
		[{ questions: [] }, /at least one question/],
		[{ questions: [q(), q(), q(), q(), q()] }, /at most 4 questions/],
		[{ questions: [q({ options: [q().options[0]] })] }, /requires 2-4 options/],
		[{ questions: [q({ options: [...q().options, { label: "C", description: "d" }, { label: "D", description: "d" }, { label: "E", description: "d" }] })] }, /requires 2-4 options/],
		[{ questions: [q({ header: "x".repeat(17) })] }, /header exceeds 16/],
		[{ questions: [q({ options: [{ label: "x".repeat(61), description: "d" }, ...q().options.slice(1)] })] }, /label exceeds 60/],
		[{ questions: [q(), q()] }, /question text must be unique/],
		[{ questions: [q({ options: [{ label: "Yes", description: "d" }, { label: "Yes", description: "d2" }] })] }, /labels must be unique/],
	];
	for (const [params, pattern] of cases) {
		const r = await run(params);
		assert.equal(r.isError, true, `expected isError for ${JSON.stringify(params).slice(0, 80)}`);
		assert.match(r.content[0].text, pattern);
		assert.equal(r.details.error, "invalid");
	}
});

test("#556: reserved labels are refused — the runtime appends the custom row itself", async () => {
	await modules();
	const tool = (await register()).registered[0];
	for (const reserved of ["Other", "Type something.", "Next"]) {
		const r = await tool.execute("id", { questions: [q({ options: [{ label: reserved, description: "d" }, { label: "B", description: "d" }] })] }, undefined, undefined, { hasUI: true, ui: uiBomb });
		assert.equal(r.isError, true, reserved);
		assert.match(r.content[0].text, /reserved/);
		assert.match(r.content[0].text, /Other, Type something\., Next/);
	}
});

test("#556: a stale preview field is tolerated — the call proceeds to the dialog", async () => {
	await modules();
	const tool = (await register()).registered[0];
	const r = await tool.execute(
		"id",
		{ questions: [q({ options: [{ label: "Yes", description: "d", preview: "# stale" }, { label: "No", description: "d" }] })] },
		undefined,
		undefined,
		{ hasUI: true, ui: uiQueue(["Yes"]) },
	);
	assert.equal(r.isError, undefined);
	assert.equal(r.details.answers[0].answer, "Yes");
	assert.ok(!("preview" in r.details.answers[0]), "the stale field must not leak into the answer details");
});

test("#556: without a UI the call errors immediately — it never reaches the dialog layer", async () => {
	await modules();
	const tool = (await register()).registered[0];
	const r = await tool.execute("id", { questions: [q()] }, undefined, undefined, { hasUI: false, ui: uiBomb });
	assert.equal(r.isError, true);
	assert.match(r.content[0].text, /no interactive UI/);
	assert.match(r.content[0].text, /plain chat/);
	assert.deepEqual(r.details, { answers: [], cancelled: true, error: "no_ui" });
});

test("#556: answers flow — single pick, custom row, multi-select — wrapped in the envelope", async () => {
	await modules();
	const tool = (await register()).registered[0];

	const single = await tool.execute("id", { questions: [q()] }, undefined, undefined, { hasUI: true, ui: uiQueue(["Yes"]) });
	assert.deepEqual(single.details.answers, [{ questionIndex: 0, question: "Proceed?", kind: "option", answer: "Yes" }]);
	assert.equal(single.details.cancelled, false);
	assert.equal(single.isError, undefined);
	assert.match(single.content[0].text, /^User has answered your questions: "Proceed\?"="Yes"\. You can now continue with the user's answers in mind\.$/);

	const custom = await tool.execute("id", { questions: [q()] }, undefined, undefined, { hasUI: true, ui: uiQueue(["Type something.", "  navy blue  "]) });
	assert.deepEqual(custom.details.answers, [{ questionIndex: 0, question: "Proceed?", kind: "custom", answer: "navy blue" }]);
	assert.match(custom.content[0].text, /"navy blue"/);

	const emptyCustom = await tool.execute("id", { questions: [q()] }, undefined, undefined, { hasUI: true, ui: uiQueue(["Type something.", "   "]) });
	assert.equal(emptyCustom.details.answers[0].answer, "(no input)", "a blank custom answer must not masquerade as a real reply");

	const multi = await tool.execute(
		"id",
		{ questions: [q({ multiSelect: true, options: [{ label: "Red", description: "d" }, { label: "Blue", description: "d" }] })] },
		undefined,
		undefined,
		{ hasUI: true, ui: uiQueue(["[ ] Red", "[ ] Blue", "✓ Done — submit selections"]) },
	);
	assert.deepEqual(multi.details.answers, [{ questionIndex: 0, question: "Proceed?", kind: "multi", answer: null, selected: ["Red", "Blue"] }]);
	assert.match(multi.content[0].text, /"Red, Blue"/);

	const two = await tool.execute(
		"id",
		{ questions: [q({ question: "First?", header: "First" }), q({ question: "Second?", header: "Second" })] },
		undefined,
		undefined,
		{ hasUI: true, ui: uiQueue(["Yes", "No"]) },
	);
	assert.deepEqual(
		two.details.answers.map((a) => [a.questionIndex, a.answer]),
		[[0, "Yes"], [1, "No"]],
		"multi-question invocations answer every question in order",
	);
});

test("#556: abandoning a dialog declines with no answers — one line, no isError", async () => {
	await modules();
	const tool = (await register()).registered[0];
	const r = await tool.execute("id", { questions: [q({ question: "First?", header: "First" }), q({ question: "Second?", header: "Second" })] }, undefined, undefined, { hasUI: true, ui: uiQueue(["Yes", undefined]) });
	assert.equal(r.isError, undefined);
	assert.deepEqual(r.details, { answers: [], cancelled: true });
	assert.equal(r.content[0].text, "User declined to answer questions");
});

test("#556: the reconciler strips the tool headless and restores it with a UI", async () => {
	await modules();
	const state = { active: ["ask_user_question", "read"] };
	const { events, pi } = await register({ active: state.active });
	const [, handler] = events[0];

	await handler({}, { hasUI: false });
	assert.deepEqual(pi.getActiveTools(), ["read"], "headless runs must not offer the questionnaire");

	await handler({}, { hasUI: true });
	assert.deepEqual(pi.getActiveTools(), ["read", "ask_user_question"], "a UI run gets the tool back");

	await handler({}, { hasUI: true });
	assert.deepEqual(pi.getActiveTools(), ["read", "ask_user_question"], "re-running with a UI must not duplicate the tool");
});

test("#556: renderers stay compact — one line per answered question, error and cancel shapes", async () => {
	await modules();
	const tool = (await register()).registered[0];
	const call = tool.renderCall({ questions: [q({ header: "Ship it" })] }, theme);
	assert.match(call.text, /Ask/);
	assert.match(call.text, /Ship it/);
	const answered = tool.renderResult({ content: [{ type: "text", text: "User has answered..." }], details: { answers: [{ questionIndex: 0, question: "Proceed?", kind: "option", answer: "Yes" }], cancelled: false } }, { expanded: false }, theme, { args: { questions: [q({ header: "Ship it" })] }, isError: false });
	assert.match(answered.text, /Ship it/);
	assert.match(answered.text, /Yes/);
	assert.ok(!answered.text.includes("\n"), "the compact result stays single-line");
	const cancelled = tool.renderResult({ content: [{ type: "text", text: "User declined to answer questions" }], details: { answers: [], cancelled: true } }, { expanded: false }, theme, { args: undefined, isError: false });
	assert.match(cancelled.text, /no answer/);
	const errored = tool.renderResult({ content: [{ type: "text", text: "Error: no interactive UI in this mode — the user never saw the questions.\nsecond line" }] }, { expanded: false }, theme, { args: undefined, isError: true });
	assert.match(errored.text, /no interactive UI/);
	assert.ok(!errored.text.includes("second line"), "errors collapse to their first line");
});

test("#556: the shipped file is the byte-exact copy under test and carries no code comments", async () => {
	const source = readFileSync(SHIPPED, "utf8");
	assert.equal(readFileSync(copy).equals(readFileSync(SHIPPED)), true, "the tested copy must be byte-identical to the shipped extension");
	for (const line of source.split("\n")) {
		const trimmed = line.trim();
		if (trimmed.startsWith("//")) assert.fail(`no code comments: ${trimmed.slice(0, 60)}`);
	}
	assert.equal(source.split("/*").length, 2, "exactly one block comment survives — the JSDoc header");
	assert.equal(source.split("*/").length, 2, "exactly one block comment survives — the JSDoc header");
	const header = source.slice(0, source.indexOf("*/"));
	assert.match(header, /#556/, "the header names the owning ticket");
});
