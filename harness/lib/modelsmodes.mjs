import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { KEYLESS_SENTINEL } from "../../credential-proxy/src/proxylifecycle/proxylifecycle.mjs";

export const LIVE_MODELS = ".sandcastle/models.json";
export const FIXTURE_MODELS = "harness/fixtures/models.json";

export function renderableModelsFiles(root) {
  assert(typeof root === "string" && root.length > 0, `renderableModelsFiles was handed ${JSON.stringify(root)} as the tree to look for model files in, and join() turns an empty root into a path relative to the working directory — a render run from elsewhere would read whichever models.json the shell happened to sit on`);
  const live = join(root, ".sandcastle/models.json");
  const fixture = join(root, "harness/fixtures/models.json");
  const files = [];
  if (existsSync(live)) {
    let proxyShaped = false;
    try {
      const providers = Object.values(JSON.parse(readFileSync(live, "utf8")).providers ?? {});
      proxyShaped =
        providers.length > 0 &&
        providers.every((p) => p.apiKey === KEYLESS_SENTINEL && String(p.baseUrl ?? "").startsWith("http://llmproxy:"));
    } catch {
      proxyShaped = false;
    }
    if (!proxyShaped) files.push(LIVE_MODELS);
  }
  if (existsSync(fixture)) files.push(FIXTURE_MODELS);
  assert(files.every((f) => [LIVE_MODELS, FIXTURE_MODELS].includes(f)), `renderableModelsFiles offered ${JSON.stringify(files)} as the model files a render can consume, and a render reads each name it is handed — anything outside the two this function knows would be read from a tree that holds nothing there`);
  return files;
}
