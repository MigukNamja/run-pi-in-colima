import { existsSync, readFileSync, writeFileSync, chmodSync, statSync } from "node:fs";
import { join } from "node:path";
import { ProxyConfigError, parseEnvText, resolveStoreDir } from "./proxylifecycle-shared.mjs";
import { deriveStoreFromModels, proxyModelsDoc } from "./proxylifecycle-derive.mjs";
import { loadStore, loadKeys, writeStore, writeKeysFile, storeEnvKeyNames } from "./proxylifecycle-store.mjs";

function resolveMigrateInputs(opts) {
  const modelsPath = opts.modelsPath;
  const envPath = opts.envPath;
  const storeDir = resolveStoreDir(opts.storeDir);
  if (!modelsPath || !envPath) throw new ProxyConfigError("migrate needs --models and --env paths");
  const modelsDoc = JSON.parse(readFileSync(modelsPath, "utf8"));
  const envText = readFileSync(envPath, "utf8");
  return {
    modelsPath,
    envPath,
    storeDir,
    dryRun: !!opts.dryRun,
    modelsDoc,
    envText,
    envMap: parseEnvText(envText),
    storeFile: join(storeDir, "providers.json"),
  };
}

function migrateExistingStore({ storeDir, storeFile, modelsDoc, envMap }) {
  const store = loadStore(storeDir);
  const keys = loadKeys(storeDir);
  chmodSync(storeFile, 0o600);
  chmodSync(join(storeDir, "provider-keys.env"), 0o600);
  for (const name of Object.keys(modelsDoc.providers ?? {})) {
    if (!store.providers[name]) {
      throw new ProxyConfigError(`provider '${name}' exists in models.json but not in the store — add it to ${storeFile} (upstream, port, apiKeyEnv, local) and re-run, or delete the store and re-derive`);
    }
  }
  const updatedKeys = [];
  for (const entry of Object.values(store.providers)) {
    if (!entry.apiKeyEnv) continue;
    const envValue = envMap[entry.apiKeyEnv];
    if (!envValue || envValue === keys[entry.apiKeyEnv]) continue;
    keys[entry.apiKeyEnv] = envValue;
    updatedKeys.push(entry.apiKeyEnv);
  }
  return { store, keys, updatedKeys, fresh: false };
}

function deriveMigratedStore({ modelsDoc, envMap, envPath, opts }) {
  const store = deriveStoreFromModels(modelsDoc, { image: opts.image, portBase: opts.portBase });
  const keys = {};
  for (const [name, entry] of Object.entries(store.providers)) {
    if (entry.apiKeyEnv && !envMap[entry.apiKeyEnv]) {
      throw new ProxyConfigError(`provider '${name}' needs ${entry.apiKeyEnv} in ${envPath} — paste the real key (unquoted) first, then re-run`);
    }
    if (entry.apiKeyEnv) keys[entry.apiKeyEnv] = envMap[entry.apiKeyEnv];
  }
  return { store, keys, updatedKeys: [], fresh: true };
}

function scopedEnvLines(envText, envKeyNames) {
  return envText.split("\n").filter((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) return true;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) return true;
    return !envKeyNames.includes(trimmed.slice(0, eq).trim());
  });
}

function migratePlan({ storeDir, dryRun, store, envMap, updatedKeys, fresh, proxiedModels, modelsDoc }) {
  const envKeyNames = storeEnvKeyNames(store);
  return {
    storeDir,
    fresh,
    dryRun,
    providers: Object.keys(store.providers),
    removedEnvKeys: envKeyNames.filter((k) => Boolean(envMap[k])),
    updatedKeys,
    modelsRewritten: JSON.stringify(proxiedModels) !== JSON.stringify(modelsDoc),
  };
}

function writeMigration({ storeDir, store, keys, updatedKeys, fresh, envPath, modelsPath, proxiedModels, envText, scopedLines }) {
  if (fresh) {
    writeStore(storeDir, store, keys);
  } else if (updatedKeys.length) {
    writeKeysFile(storeDir, keys);
  }
  if (scopedLines.join("\n") !== envText) {
    const envBackup = join(storeDir, ".env.pre-proxy.bak");
    writeFileSync(envBackup, envText, { mode: 0o600 });
    chmodSync(envBackup, 0o600);
  }
  writeFileSync(modelsPath, JSON.stringify(proxiedModels, null, 2) + "\n", { mode: statSync(modelsPath).mode & 0o777 });
  writeFileSync(envPath, scopedLines.join("\n"), { mode: statSync(envPath).mode & 0o777 });
}

export function migrate(opts = {}) {
  const ctx = resolveMigrateInputs(opts);
  const { store, keys, updatedKeys, fresh } = existsSync(ctx.storeFile)
    ? migrateExistingStore(ctx)
    : deriveMigratedStore({ ...ctx, opts });
  const proxiedModels = proxyModelsDoc(ctx.modelsDoc, store);
  const scopedLines = scopedEnvLines(ctx.envText, storeEnvKeyNames(store));
  const plan = migratePlan({ storeDir: ctx.storeDir, dryRun: ctx.dryRun, store, envMap: ctx.envMap, updatedKeys, fresh, proxiedModels, modelsDoc: ctx.modelsDoc });
  if (ctx.dryRun) return plan;
  writeMigration({ storeDir: ctx.storeDir, store, keys, updatedKeys, fresh, envPath: ctx.envPath, modelsPath: ctx.modelsPath, proxiedModels, envText: ctx.envText, scopedLines });
  return plan;
}
