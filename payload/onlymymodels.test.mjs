import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";

const ROOT = resolve(import.meta.dirname, "..");
const EXT = join(ROOT, ".sandcastle", ".pi", "extensions", "only-my-models.js");

const FIXTURE = {
	providers: {
		anthropic: {
			baseUrl: "http://proxy.invalid/v1",
			apiKey: "k",
			api: "anthropic-messages",
			models: [
				{ id: "a-one", name: "A1", reasoning: true, contextWindow: 200000, thinkingLevelMap: { low: 1 }, cost: { input: 3 } },
				{ id: "a-two" },
			],
		},
		custom: { baseUrl: "http://x.invalid", apiKey: "n", api: "openai-completions", compat: { supportsDeveloperRole: false }, models: [{ id: "c-one" }] },
		empty: { baseUrl: "http://y.invalid", models: [] },
	},
};

async function register(models) {
	const dir = mkdtempSync(join(tmpdir(), "onlymymodels-"));
	let saved;
	try {
		saved = process.env.PI_CODING_AGENT_DIR;
		if (models) writeFileSync(join(dir, "models.json"), JSON.stringify(models));
		process.env.PI_CODING_AGENT_DIR = dir;
		delete createRequire(import.meta.url).cache[EXT];		const mod = createRequire(import.meta.url)(EXT);
		const calls = {};
		const registerProvider = (name, cfg) => (calls[name] = cfg);
		mod.default({ registerProvider });
		return calls;
	} finally {
		if (saved === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = saved;
		rmSync(dir, { recursive: true, force: true });
	}
}

test("every provider with models is re-registered with exactly the file's model ids", async () => {
	const calls = await register(FIXTURE);
	assert.deepEqual(Object.keys(calls).sort(), ["anthropic", "custom"]);
	assert.deepEqual(calls.anthropic.models.map((m) => m.id), ["a-one", "a-two"]);
	assert.deepEqual(calls.custom.models.map((m) => m.id), ["c-one"]);
});

test("provider fields pass through", async () => {
	const { anthropic, custom } = await register(FIXTURE);
	assert.equal(anthropic.baseUrl, "http://proxy.invalid/v1");
	assert.equal(anthropic.api, "anthropic-messages");
	assert.deepEqual(custom.compat, { supportsDeveloperRole: false });
});

test("set fields are preserved and omitted fields get safe defaults", async () => {
	const { anthropic } = await register(FIXTURE);
	const [one, two] = anthropic.models;
	assert.equal(one.reasoning, true);
	assert.equal(one.contextWindow, 200000);
	assert.deepEqual(one.thinkingLevelMap, { low: 1 });
	assert.deepEqual(one.cost, { input: 3, output: 0, cacheRead: 0, cacheWrite: 0 });
	assert.equal(two.reasoning, false);
	assert.deepEqual(two.input, ["text"]);
	assert.equal(two.contextWindow, 128000);
	assert.equal(two.maxTokens, 16384);
});

test("no models.json registers nothing", async () => {
	assert.deepEqual(await register(null), {});
});
