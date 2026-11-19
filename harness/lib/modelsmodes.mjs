import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { KEYLESS_SENTINEL } from "../../credential-proxy/src/proxylifecycle/proxylifecycle.mjs";

export function renderableModelsFiles(root) {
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
    }
    if (!proxyShaped) files.push(".sandcastle/models.json");
  }
  if (existsSync(fixture)) files.push("harness/fixtures/models.json");
  return files;
}
