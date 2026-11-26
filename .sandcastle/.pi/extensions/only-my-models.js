const { existsSync, readFileSync } = require("node:fs");
const { homedir } = require("node:os");
const { join } = require("node:path");

const MODEL_DEFAULTS = {
	reasoning: false,
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 128000,
	maxTokens: 16384,
};

const PROVIDER_FIELDS = ["name", "baseUrl", "apiKey", "api", "headers", "authHeader", "compat"];

function withDefaults(model) {
	return { ...MODEL_DEFAULTS, ...model, cost: { ...MODEL_DEFAULTS.cost, ...(model.cost ?? {}) } };
}

function providerConfig(provider) {
	const config = {};
	for (const key of PROVIDER_FIELDS) {
		if (provider[key] !== undefined) config[key] = provider[key];
	}
	config.models = provider.models.map(withDefaults);
	return config;
}

function readModelsFile(dir) {
	const file = join(dir, "models.json");
	if (!existsSync(file)) return {};
	const parsed = JSON.parse(readFileSync(file, "utf8"));
	return parsed && typeof parsed.providers === "object" && parsed.providers !== null ? parsed.providers : {};
}

function onlyMyModels(pi) {
	const dir = process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
	for (const [name, provider] of Object.entries(readModelsFile(dir))) {
		if (!provider || !Array.isArray(provider.models) || provider.models.length === 0) continue;
		pi.registerProvider(name, providerConfig(provider));
	}
}

module.exports = onlyMyModels;
module.exports.default = onlyMyModels;
module.exports.MODEL_DEFAULTS = MODEL_DEFAULTS;
