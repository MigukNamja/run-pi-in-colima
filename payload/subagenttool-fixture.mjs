import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { cpTree } from "../harness/lib/cptree.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const PKG = resolve(ROOT, ".sandcastle", ".pi", "extensions", "subagent");

export const box = mkdtempSync(join(tmpdir(), "subagent-tool-"));
export const home = join(box, "home");
export const cwd = join(box, "project");
const pkg = join(box, "subagent");

const stubs = new Map([
  [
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
  ],
  [
    "@earendil-works/pi-tui",
    `export class Text { constructor(text) { this.text = text; } }
export class Container { constructor() { this.children = []; } addChild(c) { this.children.push(c); return c; } }
export class Markdown { constructor(text) { this.text = text; } }
export class Spacer { constructor(size) { this.size = size; } }
`,
  ],
  [
    "@earendil-works/pi-ai",
    `export function StringEnum(values, options = {}) { return { type: "string", enum: values, ...options }; }
`,
  ],
  ["@earendil-works/pi-agent-core", "export {};\n"],
  [
    "typebox",
    `export const Type = {
  Object: (properties, options = {}) => ({ type: "object", properties, ...options }),
  String: (options = {}) => ({ type: "string", ...options }),
  Boolean: (options = {}) => ({ type: "boolean", ...options }),
  Optional: (schema) => ({ ...schema, optional: true }),
  Array: (items, options = {}) => ({ type: "array", items, ...options }),
};
`,
  ],
]);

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

for (const [name, source] of stubs) {
  const dir = join(box, "node_modules", name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module", main: "index.mjs", exports: { ".": "./index.mjs" } }));
  writeFileSync(join(dir, "index.mjs"), source);
}

const MODULES = [
  ["format", "format.ts"],
  ["formatToolCall", "format-tool-call.ts"],
  ["output", "output.ts"],
  ["details", "details.ts"],
  ["execute", "execute.ts"],
  ["gate", "gate.ts"],
  ["concurrency", "concurrency.ts"],
  ["limits", "limits.ts"],
  ["renderCall", "render-call.ts"],
  ["renderResult", "render-result.ts"],
  ["renderSingle", "render-single.ts"],
  ["index", "index.ts"],
];

let loaded = null;
export async function modules() {
  assert(existsSync(join(pkg, "index.ts")), `the subagent extension was not copied into the box at ${pkg}, and modules() imports the package from there — the failure then arrives as ERR_MODULE_NOT_FOUND from inside a suite, naming neither the copy step nor this fixture`);
  if (!loaded) {
    loaded = Object.fromEntries(
      await Promise.all(MODULES.map(async ([key, file]) => [key, await import(pathToFileURL(join(pkg, file)).href)])),
    );
  }
  assert(
    Object.keys(loaded).length === MODULES.length,
    `modules() resolved ${Object.keys(loaded).length} of the ${MODULES.length} modules the subagenttool suites import, and a missing key fails its caller on an undefined member instead of on the behaviour the suite pins`,
  );
  assert(
    typeof loaded.execute.executeSubagentTool === "function" && typeof loaded.output.getFinalOutput === "function",
    `the copied package came up without its dispatch and output entry points (${typeof loaded.execute?.executeSubagentTool}, ${typeof loaded.output?.getFinalOutput}), so the suites would exercise a stub rather than the shipped modules`,
  );
  return loaded;
}

export const usage = { input: 1200, output: 340, cacheRead: 50, cacheWrite: 0, cost: 0.0123, contextTokens: 1500, turns: 2 };

export function single(over = {}) {
  const result = { agent: "a1", agentSource: "user", task: "do it", exitCode: 0, messages: [], stderr: "", usage, model: "p/m", ...over };
  assert(
    typeof result.task === "string" && Array.isArray(result.messages),
    `a fixture result carries a ${typeof result.task} task and ${Array.isArray(result.messages) ? "a" : typeof result.messages} messages, and the output and renderer paths read both — a result missing one asserts against undefined instead of against the behaviour under test`,
  );
  for (const key of Object.keys(over)) {
    assert(key in result, `single() dropped the ${JSON.stringify(key)} override, so a default answers for a field the caller meant to set and the suite measures the fixture rather than the case it names`);
  }
  return result;
}

export const textMessage = (text) => {
  assert(typeof text === "string", `textMessage was handed ${JSON.stringify(text)} as an assistant message's text, and getFinalOutput returns the last text part verbatim — a non-string part makes the suite's final-text assertion compare two undefineds`);
  const message = { role: "assistant", content: [{ type: "text", text }] };
  assert(message.role === "assistant" && message.content[0].type === "text", `textMessage built a ${message.role} message whose part is tagged ${message.content[0].type}, and getDisplayItems keeps assistant text parts only — a mistagged part drops the text the suite asserts on`);
  return message;
};

export const toolMessage = (names) => {
  assert(Array.isArray(names) && names.every((name) => typeof name === "string"), `toolMessage was handed ${JSON.stringify(names)} as tool names, and formatToolCall dispatches on the name — a non-string name formats as a call the suite never meant to make`);
  const message = { role: "assistant", content: names.map((name) => ({ type: "toolCall", name, arguments: { command: "ls -la" } })) };
  assert(message.content.length === names.length, `toolMessage built ${message.content.length} parts for ${names.length} names, and the display-items suite asserts one toolCall per name — a dropped part is a call the assertion counts as absent`);
  return message;
};

export const detailsFor = (mode, results) => {
  assert(Array.isArray(results), `detailsFor was handed ${JSON.stringify(results)} as the result list, and the renderers count and iterate it — a non-array renders as a detail block the suite reads as empty`);
  const details = { mode, agentScope: "user", projectAgentsDir: null, results };
  assert(details.mode === mode, `detailsFor stamped mode ${JSON.stringify(details.mode)} for ${JSON.stringify(mode)}, and the renderer picks its collapse layout off that field — a mismatch renders the wrong shape and the assertion still passes on text`);
  return details;
};

function flat(node) {
  assert(node === undefined || node === null || typeof node === "object" || typeof node === "string", `a renderer returned ${typeof node}, and the renderers return a component tree or a string — anything else flattens to nothing and the suite asserts on an empty render`);
  if (typeof node === "string") return [node];
  if (!node) return [];
  if (node.text != null) {
    assert(typeof node.text === "string", `a render node carries text of ${typeof node.text}, and flat() returns it verbatim — a non-string joins into the rendered text as its own source form, so an assertion compares against the fixture's formatting rather than the renderer's`);
    return [node.text];
  }
  if (Array.isArray(node.children)) return node.children.flatMap(flat);
  return [];
}

export const rendered = (node) => {
  const parts = flat(node);
  assert(parts.every((part) => typeof part === "string"), `rendered() flattened the tree to ${JSON.stringify(parts.filter((part) => typeof part !== "string"))} among its parts, and the join below stringifies each one — a non-string part puts the assertion's own noise into the text it matches`);
  const text = parts.join("\n");
  assert(typeof text === "string", `rendered() flattened the render tree to ${typeof text}, and every renderer assertion matches text against it — a non-string makes a regex match throw instead of failing the case it pins`);
  return text;
};
