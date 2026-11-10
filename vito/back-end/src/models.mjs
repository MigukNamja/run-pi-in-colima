import { readFileSync } from "node:fs";

/**
 * The steward's projection of the host model store (`.sandcastle/models.json` — the credential
 * proxy's store and the orchestrator's `--model` source) onto the cockpit's
 * `RunnerModelCatalogResponse`. One list, the store's: the cockpit never hand-maintains a
 * second one (#518).
 *
 * pi is the one runner with a store; every other discovery runner has no host installation on
 * a Vito machine and answers `source: "unavailable"`. A runner outside this set has no
 * discovery path and the route 400s, per the contract the cockpit compiles against.
 */
export const MODEL_DISCOVERY_RUNNERS = [
  "claude",
  "codex",
  "opencode",
  "cursor",
  "junie",
  "antigravity",
  "kimi",
  "pi",
];

const DISCOVERY_RUNNER_SET = new Set(MODEL_DISCOVERY_RUNNERS);

export function isDiscoveryRunner(runner) {
  return DISCOVERY_RUNNER_SET.has(runner);
}

export function unavailableCatalog(runner, reason) {
  return { runner, models: [], source: "unavailable", stale: false, ...(reason ? { reason } : {}) };
}

/**
 * Read and project the store. Never throws, never a 500: a missing or unparseable store is an
 * `unavailable` answer with an empty list, so the pill degrades to `auto` alone instead of a
 * hard-coded fallback. The file is read per request, so a store edit shows up without a
 * steward restart.
 */
export function piModelCatalog(modelsJsonPath) {
  let store;
  try {
    store = JSON.parse(readFileSync(modelsJsonPath, "utf8"));
  } catch (e) {
    return unavailableCatalog("pi", `the model store is unreadable at ${modelsJsonPath}: ${e?.message ?? e}`);
  }
  const models = projectModelStore(store);
  if (models === null) {
    return unavailableCatalog("pi", `the model store at ${modelsJsonPath} is not a {providers: {<provider>: {models: [{id, name, …}]}}} document`);
  }
  return { runner: "pi", models, source: "live", stale: false };
}

/**
 * The store's `providers.<provider>.models[]` rows onto one flat option list, in the store's
 * own order — providers in document order, models in each provider's array order. `id` joins
 * provider and model name as `provider/model`; a slash inside the model name is part of the
 * store's key, never re-split. Any shape deviation (no providers object, a provider without a
 * models array, a model without an id) makes the whole store unprojectable — an id the picker
 * cannot name is worse than an honest `unavailable`.
 */
export function projectModelStore(store) {
  if (!isStoreDocument(store)) return null;
  const models = [];
  for (const [provider, def] of Object.entries(store.providers)) {
    if (provider === "" || !isProviderEntry(def)) return null;
    for (const model of def.models) {
      const projected = projectModelRow(provider, model);
      if (projected === null) return null;
      models.push(projected);
    }
  }
  return models;
}

function isStoreDocument(store) {
  if (!store || typeof store !== "object" || Array.isArray(store)) return false;
  const providers = store.providers;
  return Boolean(providers) && typeof providers === "object" && !Array.isArray(providers);
}

function isProviderEntry(def) {
  return Boolean(def) && typeof def === "object" && !Array.isArray(def) && Array.isArray(def.models);
}

function projectModelRow(provider, model) {
  if (!model || typeof model !== "object" || Array.isArray(model)) return null;
  if (typeof model.id !== "string" || model.id === "") return null;
  const id = `${provider}/${model.id}`;
  return {
    id,
    label: typeof model.name === "string" && model.name !== "" ? model.name : id,
    description: modelDescription(model),
  };
}

function contextLabel(contextWindow) {
  if (typeof contextWindow !== "number" || !Number.isFinite(contextWindow) || contextWindow <= 0) return null;
  if (contextWindow >= 1_048_576) return `${Math.round((contextWindow / 1_048_576) * 10) / 10}M ctx`;
  return `${Math.round(contextWindow / 1024)}k ctx`;
}

function costLabel(cost) {
  if (!cost || typeof cost !== "object" || Array.isArray(cost)) return null;
  if (typeof cost.input !== "number" || typeof cost.output !== "number") return null;
  return `$${cost.input.toFixed(2)} in, $${cost.output.toFixed(2)} out per M`;
}

/** One line of what the picker usefully shows: context window, cost, and whether reasoning
 *  effort applies (a reasoning model offers pi's `:effort` suffix on its id). */
export function modelDescription(model) {
  const parts = [
    contextLabel(model?.contextWindow),
    costLabel(model?.cost),
    model?.reasoning === true ? "reasoning" : null,
  ];
  return parts.filter((part) => part !== null).join(" · ");
}
