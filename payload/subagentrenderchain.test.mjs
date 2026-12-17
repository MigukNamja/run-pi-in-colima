import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { register } from "node:module";
import { pathToFileURL } from "node:url";

const stripSkip = process.features.typescript === "strip" ? false : "node has no native type stripping";
const box = mkdtempSync(join(tmpdir(), "subagent-render-chain-"));

const TUI = `export class Container { constructor() { this.children = []; } addChild(c) { this.children.push(c); } }
export class Text { constructor(text) { this.text = text; } }
export class Spacer { constructor(n) { this.n = n; } }
export class Markdown { constructor(text) { this.text = text; } }
`;
const PI = `export function getMarkdownTheme() { return {}; }\nexport function formatReadLineRange() { return ""; }\n`;
const tuiFile = join(box, "tui.mjs");
const piFile = join(box, "pi.mjs");
writeFileSync(tuiFile, TUI);
writeFileSync(piFile, PI);

const HOOK = `const map = {
  "@earendil-works/pi-tui": ${JSON.stringify(pathToFileURL(tuiFile).href)},
  "@earendil-works/pi-coding-agent": ${JSON.stringify(pathToFileURL(piFile).href)},
};
export async function resolve(specifier, context, next) {
  if (map[specifier]) return { url: map[specifier], shortCircuit: true };
  return next(specifier, context);
}
export async function load(url, context, next) {
  if (url.includes("/extensions/subagent/") && url.endsWith(".ts")) return next(url, { ...context, format: "module-typescript" });
  return next(url, context);
}`;

const bold = (t) => t;
const theme = { fg: (_c, t) => t, bold };

function result(step, agent, exitCode, text) {
  return {
    agent,
    agentSource: "user",
    task: `task ${step}`,
    exitCode,
    messages: [
      {
        role: "assistant",
        content: [
          { type: "toolCall", name: "read", arguments: { path: "a.txt" } },
          { type: "text", text },
        ],
      },
    ],
    stderr: "",
    usage: { input: 100, output: 50, cacheRead: 0, cacheWrite: 0, cost: 0.01, contextTokens: 0, turns: 1 },
    step,
  };
}

const details = {
  mode: "chain",
  agentScope: "user",
  projectAgentsDir: null,
  results: [result(1, "scout", 0, "found it"), result(2, "worker", 1, "broke")],
};

let mod = null;
async function render(expanded) {
  if (!mod) {
    register(`data:text/javascript,${encodeURIComponent(HOOK)}`);
    mod = await import("../.sandcastle/.pi/extensions/subagent/render-chain.ts");
  }
  return mod.renderChainResult(details, expanded, theme);
}

function flatten(node) {
  if (node.children) return node.children.map(flatten).join("\n");
  return node.text ?? "";
}

test("expanded chain: step titles, n/m header, per-step output and the Total line", { skip: stripSkip }, async () => {
  const text = flatten(await render(true));
  assert.match(text, /✗ chain 1\/2 steps/);
  assert.match(text, /─── Step 1: scout ✓/);
  assert.match(text, /─── Step 2: worker ✗/);
  assert.match(text, /Task: task 1/);
  assert.match(text, /found it/);
  assert.match(text, /Total: 2 turns ↑200 ↓100 \$0\.0200/);
});

test("collapsed chain: step titles, n/m header, Total line and the expand hint", { skip: stripSkip }, async () => {
  const text = flatten(await render(false));
  assert.match(text, /chain 1\/2 steps/);
  assert.match(text, /─── Step 1: scout ✓/);
  assert.match(text, /─── Step 2: worker ✗/);
  assert.match(text, /Total: 2 turns/);
  assert.match(text, /\(Ctrl\+O to expand\)/);
});
