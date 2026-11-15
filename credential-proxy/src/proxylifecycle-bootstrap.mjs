import { existsSync, readFileSync, writeFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { NETWORK_ALIAS, ProxyConfigError, parseEnvText, resolveStoreDir } from "./proxylifecycle-shared.mjs";
import { deriveStoreFromModels, proxyModelsDoc } from "./proxylifecycle-derive.mjs";
import { writeStore, storeEnvKeyNames } from "./proxylifecycle-store.mjs";

function proxyShapeHost(baseUrl) {
  try {
    return new URL(baseUrl ?? "").hostname;
  } catch {
    return "";
  }
}

function resolveBootstrapInputs(opts) {
  const modelsPath = opts.modelsPath;
  const storeDir = resolveStoreDir(opts.storeDir);
  if (!modelsPath) throw new ProxyConfigError("bootstrap needs --models <path> (it derives the provider set from a pre-proxy models.json)");
  const modelsDoc = JSON.parse(readFileSync(modelsPath, "utf8"));
  const providers = modelsDoc?.providers;
  if (!providers || typeof providers !== "object" || Array.isArray(providers)) {
    throw new ProxyConfigError(`${modelsPath} has no providers object — bootstrap derives the store from it; run bin/init-repo.sh once so models.json exists, then re-run`);
  }
  return {
    modelsPath,
    storeDir,
    rederive: !!opts.rederive,
    printOnly: !!opts.printRequiredKeys,
    modelsDoc,
    providers,
    storeFile: join(storeDir, "providers.json"),
  };
}

function refuseExistingStore({ storeFile, modelsPath, providers, rederive }) {
  if (!existsSync(storeFile) || rederive) return;
  const proxyShaped = Object.values(providers).some((p) => proxyShapeHost(p?.baseUrl) === NETWORK_ALIAS);
  if (proxyShaped) {
    throw new ProxyConfigError(`the store at ${storeFile} is already live and ${modelsPath} already points at ${NETWORK_ALIAS} — nothing to bootstrap; launch with bin/tui.sh (--rederive is only for re-deriving from a pre-proxy ${modelsPath})`);
  }
  throw new ProxyConfigError(`store already exists at ${storeFile} — bootstrap never clobbers an existing store (custody, not stale state). To extend or re-verify it run bin/migrate-proxy-stage1.sh; to re-derive it deliberately re-run with --rederive from a pre-proxy ${modelsPath}`);
}

function refuseProxyShapedProviders({ modelsPath, providers }) {
  for (const [name, p] of Object.entries(providers)) {
    if (proxyShapeHost(p?.baseUrl) !== NETWORK_ALIAS) continue;
    throw new ProxyConfigError(`${modelsPath} is already proxy-shaped (provider '${name}' baseUrl points at ${NETWORK_ALIAS}) — the real upstreams are unrecoverable from the repo once stage 1 has run. Copy the pre-migration provider baseUrls back from your host pi config (~/.pi/agent/models.json — a re-provision re-copies it while no store is live) or re-paste the upstreams into ${modelsPath}, then re-run; bootstrap never guesses an upstream`);
  }
}

function collectBootstrapKeys(required) {
  const supplied = process.stdin.isTTY ? {} : parseEnvText(readFileSync(0, "utf8"));
  const missing = required.filter((k) => !supplied[k]);
  if (missing.length) {
    throw new ProxyConfigError(`bootstrap needs a non-empty value for ${missing.join(", ")} on fd 0 (NAME=value lines) — bin/bootstrap-store.sh prompts for them with hidden input; key values never ride argv and never touch a temp file`);
  }
  const keys = {};
  for (const k of required) keys[k] = supplied[k];
  const unexpected = Object.keys(supplied).filter((k) => !Object.hasOwn(keys, k));
  if (unexpected.length) {
    throw new ProxyConfigError(`stdin carried name(s) the derived store does not require: ${unexpected.join(", ")} — expected exactly ${required.join(", ") || "(every provider is keyless)"}. Forward names (GH_TOKEN and friends) go to forwards.env, never here`);
  }
  return keys;
}

export function bootstrap(opts = {}) {
  const ctx = resolveBootstrapInputs(opts);
  refuseExistingStore(ctx);
  refuseProxyShapedProviders(ctx);
  const store = deriveStoreFromModels(ctx.modelsDoc, { image: opts.image, portBase: opts.portBase });
  const required = storeEnvKeyNames(store);
  if (ctx.printOnly) {
    process.stdout.write(required.join("\n") + (required.length ? "\n" : ""));
    return { storeDir: ctx.storeDir, printOnly: ctx.printOnly, providers: Object.keys(store.providers), requiredKeys: required };
  }
  const keys = collectBootstrapKeys(required);
  writeStore(ctx.storeDir, store, keys);
  const proxiedModels = proxyModelsDoc(ctx.modelsDoc, store);
  writeFileSync(ctx.modelsPath, JSON.stringify(proxiedModels, null, 2) + "\n", { mode: statSync(ctx.modelsPath).mode & 0o777 });
  return { storeDir: ctx.storeDir, providers: Object.keys(store.providers), requiredKeys: required, rederived: ctx.rederive, modelsRewritten: true };
}
