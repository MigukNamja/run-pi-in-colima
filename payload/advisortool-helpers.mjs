/**
 * Sandbox harness for the advisortool family: the box — a throwaway module
 * tree carrying the shipped advisor extension under stubbed pi packages
 * (getAgentDir, typebox schemas, the pi-ai compat stream) — plus the
 * agent-dir + git fixtures and cleanup. The stream and model-registry
 * fakes live in advisortool-registries.mjs; the pi/event/command drivers
 * in advisortool-drivers.mjs.
 */

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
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
export const modules = async () => {
	if (!mod) mod = await import(pathToFileURL(join(copy, "index.ts")).href);
	return mod;
};

export const fullConfig = {
	advisor: "greenpt/deepseek-v4.1-flash-1017",
	advisorEffort: "high",
	advisorFallbackModel: "tensorx/deepseek/deepseek-v4.1-flash-1017",
	advisorOutcomeLogging: true,
};

export const writeAdvisorConfig = (config) => {
	writeFileSync(join(globalThis.__ADVISOR_AGENT_DIR, "advisor.json"), JSON.stringify(config));
};

export const freshAgentDir = (config = fullConfig) => {
	const dir = mkdtempSync(join(tmpdir(), "advisor-home-"));
	tempDirs.push(dir);
	globalThis.__ADVISOR_AGENT_DIR = dir;
	if (config !== null) writeAdvisorConfig(config);
	return dir;
};

export const gitRepo = () => {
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

export const cleanup = () => {
	rmSync(box, { recursive: true, force: true });
	tempDirs.forEach((dir) => rmSync(dir, { recursive: true, force: true }));
};

