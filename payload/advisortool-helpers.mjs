/**
 * Sandbox harness for the advisortool family: the box — a throwaway module
 * tree carrying the shipped advisor extension under stubbed pi packages
 * (getAgentDir, typebox schemas, the pi-ai compat stream) — plus the
 * agent-dir + git fixtures and cleanup. The stream and model-registry
 * fakes live in advisortool-registries.mjs; the pi/event/command drivers
 * in advisortool-drivers.mjs.
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import { cpTree } from "../harness/lib/cptree.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const SHIPPED = join(ROOT, ".sandcastle", ".pi", "extensions", "advisor");
export const stripSkip = process.features.typescript === "strip" ? false : "node has no native type stripping";

export const box = mkdtempSync(join(tmpdir(), "advisor-tool-"));
const tempDirs = [box];
writeFileSync(join(box, "package.json"), JSON.stringify({ type: "module" }));
const copy = join(box, "advisor");
cpTree(SHIPPED, copy, { recursive: true });

function writePackage(name, exports) {
	assert(typeof name === "string" && name.length > 0, `writePackage was handed ${JSON.stringify(name)} as a stub package's name, and join(box, "node_modules", "") is node_modules itself — the stub's package.json then overwrites the tree's, and every later stub lands beside it`);
	const dir = join(box, "node_modules", name);
	mkdirSync(dir, { recursive: true });
	writeFileSync(
		join(dir, "package.json"),
		JSON.stringify({ type: "module", exports: Object.fromEntries(Object.keys(exports).map((key) => [key, `./${key === "." ? "index" : key.slice(2)}.mjs`])) }),
	);
	Object.entries(exports).forEach(([key, source]) => {
		writeFileSync(join(dir, `${key === "." ? "index" : key.slice(2)}.mjs`), source);
	});
	const written = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
	assert(Object.keys(written.exports).length === Object.keys(exports).length, `the stub ${name} was written with ${Object.keys(written.exports).length} export entries for ${Object.keys(exports).length} stubbed modules, and the copied extension resolves its pi imports through that map — a dropped entry is a module the import cannot find`);
	assert(written.type === "module", `the stub ${name} was written without type: module, and its sources are ESM — Node then reads them as CommonJS and the extension's import of the stub throws on the first export`);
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
export const modules = async () => {
	assert(existsSync(join(copy, "index.ts")), `the advisor extension was not copied into the box at ${copy}, and this imports it from there — the failure then arrives as ERR_MODULE_NOT_FOUND from inside a test, with nothing naming the copy step`);
	if (!mod) mod = await import(pathToFileURL(join(copy, "index.ts")).href);
	assert(mod !== null && typeof mod === "object", `the copied advisor extension imported as ${typeof mod} rather than a module namespace, and registered() calls its default export — the registration then runs against nothing`);
	assert(typeof mod.default === "function", `the copied advisor extension exports no default function, and registered() calls m.default(pi) to make it subscribe — every tool in the family then fails on a TypeError off undefined`);
	return mod;
};

export const fullConfig = {
	advisor: "greenpt/deepseek-v4.1-flash-1017",
	advisorEffort: "high",
	advisorFallbackModel: "tensorx/deepseek/deepseek-v4.1-flash-1017",
	advisorOutcomeLogging: true,
};

export const writeAdvisorConfig = (config) => {
	assert(typeof globalThis.__ADVISOR_AGENT_DIR === "string" && globalThis.__ADVISOR_AGENT_DIR.length > 0, `writeAdvisorConfig was called with no agent dir set (${JSON.stringify(globalThis.__ADVISOR_AGENT_DIR)}), and the config has to land where the extension reads it — join(undefined, "advisor.json") throws a TypeError that names neither the fixture nor the caller`);
	assert(typeof config === "object" && config !== null, `writeAdvisorConfig was handed ${JSON.stringify(config)} as the advisor config, and the extension reads advisor.json as an object — a scalar serialises to a bare value and every key the picker reads comes back undefined`);
	writeFileSync(join(globalThis.__ADVISOR_AGENT_DIR, "advisor.json"), JSON.stringify(config));
};

export const freshAgentDir = (config = fullConfig) => {
	assert(typeof config === "object" || config === null, `freshAgentDir was handed ${JSON.stringify(config)} as the advisor config to seed, and the extension reads it as an object — a scalar is written out as a bare value and the picker reads no model from it`);
	const dir = mkdtempSync(join(tmpdir(), "advisor-home-"));
	tempDirs.push(dir);
	globalThis.__ADVISOR_AGENT_DIR = dir;
	if (config !== null) writeAdvisorConfig(config);
	assert(config === null || existsSync(join(dir, "advisor.json")), `freshAgentDir handed out ${dir} as the agent dir without an advisor.json in it, and the extension reads the model to consult from that file — every call then fails with "No advisor model configured" instead of the behaviour under test`);
	return dir;
};

export const gitRepo = () => {
	const dir = mkdtempSync(join(tmpdir(), "advisor-git-"));
	tempDirs.push(dir);
	const run = (args) => {
		assert(Array.isArray(args) && args.every((arg) => typeof arg === "string"), `the git fixture was handed ${JSON.stringify(args)} as argv, and execFileSync passes it straight to git — a non-string argument is coerced or rejected, so the fixture sets up a repo the extension then reads wrongly`);
		const out = execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd: dir, encoding: "utf8" });
		assert(typeof out === "string", `the git fixture read git's ${typeof out} rather than text out of a call it asked for utf8 — the fixture's own status probe then stringifies a buffer, and a fixture that cannot report its own state cannot be trusted`);
		return out;
	};
	run(["init", "-q"]);
	writeFileSync(join(dir, "tracked.txt"), "line one\nline two\n");
	run(["add", "tracked.txt"]);
	run(["commit", "-q", "-m", "init"]);
	writeFileSync(join(dir, "tracked.txt"), "line one\nCHANGED\n");
	writeFileSync(join(dir, "new.txt"), "new file\n");
	const status = run(["status", "--porcelain"]);
	assert(status.includes("tracked.txt"), `the git fixture reports a clean tracked.txt (${JSON.stringify(status)}), and the extension's git context is read off exactly that diff — a fixture with no change measures an unchanged tree`);
	assert(status.includes("new.txt"), `the git fixture reports no untracked new.txt (${JSON.stringify(status)}), and the fixture promises one untracked file beside the modified tracked one — the extension's context then omits the case it is meant to cover`);
	return dir;
};

export const cleanup = () => {
	assert(tempDirs.every((dir) => typeof dir === "string" && dir.length > 0), `cleanup was handed ${JSON.stringify(tempDirs.filter((dir) => typeof dir !== "string" || dir.length === 0))} among the fixture dirs it removes, and rmSync with force skips what it cannot resolve — those fixtures leak into the temp dir for the rest of the run`);
	assert(tempDirs.every((dir) => !dir.startsWith(ROOT + "/") && dir !== ROOT), `cleanup removes ${JSON.stringify(tempDirs.filter((dir) => dir === ROOT || dir.startsWith(ROOT + "/")))} recursively, and they are fixture dirs under the temp dir — a path inside the tree here deletes tracked work`);
	rmSync(box, { recursive: true, force: true });
	tempDirs.forEach((dir) => rmSync(dir, { recursive: true, force: true }));
};

