import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { KEYLESS_SENTINEL } from "../../credential-proxy/src/proxylifecycle/proxylifecycle-shared.mjs";

export const SYNTHETIC_MODEL = "model-a";

export function hostModelsPath() {
  const agentDir = process.env.PI_CODING_AGENT_DIR ?? join(process.env.HOME ?? "", ".pi", "agent");
  assert(agentDir.length > 0, `the host pi agent directory must be configured; received ${JSON.stringify(agentDir)}`);
  const path = join(agentDir, "models.json");
  assert(path.endsWith("models.json"), `the host catalog path must name models.json; received ${path}`);
  return path;
}

export function provisionableCatalog(doc) {
  assert(doc?.providers && typeof doc.providers === "object" && !Array.isArray(doc.providers), `the catalog must contain a providers object; received ${Object.keys(doc?.providers ?? {})}`);
  const providers = Object.fromEntries(Object.entries(doc.providers).map(([provider, config]) => [
    provider,
    {
      ...config,
      apiKey: config.apiKey === KEYLESS_SENTINEL
        ? KEYLESS_SENTINEL
        : `\${${provider.replace(/[^A-Za-z0-9]/g, "_").toUpperCase()}_API_KEY}`,
    },
  ]));
  assert(Object.keys(providers).length > 0, `the catalog must retain at least one provider; received ${Object.keys(providers)}`);
  return { providers };
}

export function hostDocument() {
  const path = hostModelsPath();
  assert(existsSync(path), `the host model catalog must exist; received ${path}`);
  const doc = JSON.parse(readFileSync(path, "utf8"));
  assert(doc?.providers && typeof doc.providers === "object" && !Array.isArray(doc.providers), `the host catalog must contain a providers object; received ${path}`);
  return provisionableCatalog(doc);
}

export function catalogModels() {
  const doc = hostDocument();
  assert(doc.providers && typeof doc.providers === "object", `the host catalog providers must be an object; received ${Object.keys(doc.providers ?? {})}`);
  const models = Object.entries(doc.providers).flatMap(([provider, config]) =>
    (config.models ?? []).map((model) => ({ id: model.id, ref: `${provider}/${model.id}`, provider })),
  );
  assert(models.length > 0, `the host catalog must declare a model; received ${Object.keys(doc.providers)}`);
  return models;
}

export function syntheticCatalog() {
  const firstModel = { id: SYNTHETIC_MODEL };
  const doc = {
    providers: {
      greenpt: { baseUrl: "https://greenpt.invalid/v1", apiKey: "${GREENPT_API_KEY}", models: [firstModel] },
      kapitsa: { baseUrl: "https://kapitsa.invalid/v1", apiKey: "${KAPITSA_API_KEY}", models: [{ id: "model-b" }] },
      tensorx: { baseUrl: "https://tensorx.invalid/v1", apiKey: "${TENSORX_API_KEY}", models: [{ id: "model-c" }] },
    },
  };
  assert(typeof firstModel.id === "string" && firstModel.id.length > 0, `the synthetic model ID must be nonempty; received ${firstModel.id}`);
  assert(Object.keys(doc.providers).length === 3, `the synthetic catalog must contain three providers; received ${Object.keys(doc.providers)}`);
  return doc;
}
