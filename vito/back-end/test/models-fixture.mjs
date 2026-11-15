import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const ROOT = resolve(import.meta.dirname, "..", "..", "..");

export function stubSupervisor() {
  return { activeRunId: null, dispose: async () => {}, cancel: () => {}, failureFor: () => null, startReadiness: () => ({ ok: true }) };
}

export async function listen(steward) {
  const bound = await steward.listen();
  return `http://127.0.0.1:${bound.port}`;
}

export async function get(base, path) {
  const res = await fetch(`${base}${path}`);
  const raw = Buffer.from(await res.arrayBuffer());
  return { status: res.status, text: raw.toString("utf8") };
}

/** The host store's own catalog — same providers, same order, same ids — with the metadata
 *  fields the projection reads. The ids are the ones `spawn-one --model` must accept verbatim;
 *  a slash inside a model name (`tensorx/qwen/…`, `splash/unsloth/…:UD-Q4_K_M`) is part of the
 *  store's key, never re-split. */
export const FIXTURE_STORE = {
  providers: {
    greenpt: {
      models: [
        { id: "glm-5.3-flash", name: "GLMv5.3f", contextWindow: 131077, maxTokens: 100000, reasoning: true, cost: { input: 0.11, output: 0.44, cacheRead: 0.022, cacheWrite: 0.11 } },
        { id: "deepseek-v4.1-flash", name: "DSv4.1f", contextWindow: 131077, maxTokens: 100000, reasoning: true, cost: { input: 0.22, output: 1.1, cacheRead: 0.011, cacheWrite: 0.22 } },
        { id: "deepseek-v4.1-flash-1017", name: "DSv4.1f-1017", contextWindow: 131077, maxTokens: 100000, reasoning: true, cost: { input: 0.36, output: 1.45, cacheRead: 0.04, cacheWrite: 0.36 } },
        { id: "minimax-m2.5", name: "minimax-m2.5", contextWindow: 131077, maxTokens: 100000, reasoning: true, cost: { input: 0.33, output: 1.32, cacheRead: 0.0825, cacheWrite: 0.33 } },
        { id: "glm-5.3", name: "glm-5.3", contextWindow: 131077, maxTokens: 100000, reasoning: true, cost: { input: 1.1, output: 4.4, cacheRead: 0.275, cacheWrite: 1.1 } },
        { id: "kimi-k3", name: "kimi-k3", contextWindow: 131077, maxTokens: 100000, reasoning: true, cost: { input: 3.3, output: 16.5, cacheRead: 0.825, cacheWrite: 3.3 } },
      ],
    },
    kapitsa: {
      models: [
        { id: "qwen3.8-27b", name: "local Qwen3.8-27B-Q4", contextWindow: 131077, maxTokens: 100000, reasoning: true, cost: { input: 0.11, output: 0.44, cacheRead: 0.022, cacheWrite: 0.11 } },
      ],
    },
    splash: {
      models: [
        { id: "unsloth/Qwen3.8-27B-GGUF:UD-Q4_K_M", name: "local Qwen3.8-27B-Q4", contextWindow: 131077, maxTokens: 100000, reasoning: true, cost: { input: 0.11, output: 0.44, cacheRead: 0.022, cacheWrite: 0.11 } },
      ],
    },
    tensorx: {
      models: [
        { id: "deepseek/deepseek-v4.1-flash-1017", name: "deepseek/deepseek-v4.1-flash-1017", contextWindow: 1048576, maxTokens: 64000, reasoning: true, cost: { input: 0.5, output: 1.5, cacheRead: 0.13, cacheWrite: 0.5 } },
        { id: "z-ai/glm-5.3-flash", name: "z-ai/glm-5.3-flash", contextWindow: 1048576, maxTokens: 64000, reasoning: true, cost: { input: 0.2, output: 0.5, cacheRead: 0.05, cacheWrite: 0.2 } },
        { id: "z-ai/glm-5.3", name: "z-ai/glm-5.3", contextWindow: 1048576, maxTokens: 64000, reasoning: true, cost: { input: 1.75, output: 4.5, cacheRead: 0.4375, cacheWrite: 1.75 } },
        { id: "moonshotai/kimi-k3.1-pro", name: "moonshotai/kimi-k3.1-pro", contextWindow: 1048576, maxTokens: 64000, reasoning: true, cost: { input: 3.0, output: 15.0, cacheRead: 0.75, cacheWrite: 3.0 } },
        { id: "qwen/qwen3.8-2.4t-a95b", name: "qwen/qwen3.8-2.4t-a95b", contextWindow: 262144, maxTokens: 64000, reasoning: true, cost: { input: 2.5, output: 6.0, cacheRead: 0.63, cacheWrite: 2.5 } },
      ],
    },
  },
};

export const ALL_IDS = [
  "greenpt/glm-5.3-flash",
  "greenpt/deepseek-v4.1-flash",
  "greenpt/deepseek-v4.1-flash-1017",
  "greenpt/minimax-m2.5",
  "greenpt/glm-5.3",
  "greenpt/kimi-k3",
  "kapitsa/qwen3.8-27b",
  "splash/unsloth/Qwen3.8-27B-GGUF:UD-Q4_K_M",
  "tensorx/deepseek/deepseek-v4.1-flash-1017",
  "tensorx/z-ai/glm-5.3-flash",
  "tensorx/z-ai/glm-5.3",
  "tensorx/moonshotai/kimi-k3.1-pro",
  "tensorx/qwen/qwen3.8-2.4t-a95b",
];

export function storeDir() {
  return mkdtempSync(join(tmpdir(), "steward-models-"));
}
