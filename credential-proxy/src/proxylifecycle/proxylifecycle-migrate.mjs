import assert from "node:assert";
import { existsSync, readFileSync, writeFileSync, chmodSync, statSync } from "node:fs";
import { join } from "node:path";
import { ProxyConfigError, parseEnvText, resolveStoreDir } from "./proxylifecycle-shared.mjs";
import { deriveProviderEntry, deriveStoreFromModels, proxyModelsDoc, readModelsInputs } from "./proxylifecycle-derive.mjs";
import { loadStore, loadKeys, writeStore, writeKeysFile, storeEnvKeyNames } from "./proxylifecycle-store.mjs";

function resolveMigrateInputs(opts) {
  assert(typeof opts === "object" && opts !== null, `migrate resolves its inputs from an options object (got ${typeof opts})`);
  const envPath = opts.envPath;
  if (!opts.modelsPath || !envPath) throw new ProxyConfigError("migrate needs --models and --env paths");
  const { modelsPath, storeDir, modelsDoc, storeFile } = readModelsInputs(opts, { command: "migrate", needs: "migrate needs --models and --env paths" });
  const envText = readFileSync(envPath, "utf8");
  const envMap = parseEnvText(envText);
  assert(
    Object.keys(envMap).every((k) => envText.includes(`${k}=`)),
    "every parsed env key is declared in the env text",
  );
  assert(storeFile === join(storeDir, "providers.json"), `migrate reads and writes the one store file its store dir names (${storeFile})`);
  return {
    modelsPath,
    envPath,
    storeDir,
    dryRun: !!opts.dryRun,
    modelsDoc,
    envText,
    envMap,
    storeFile,
  };
}

function extendStoreWithMissing({ modelsDoc, envMap, envPath, store }) {
  const missing = Object.keys(modelsDoc.providers ?? {}).filter((name) => !store.providers[name]);
  if (missing.length === 0) return [];
  assert(missing.every((name) => modelsDoc.providers[name] && typeof modelsDoc.providers[name] === "object"), `every extended provider name resolves to a provider entry in models.json (missing read ${JSON.stringify(missing)}, models.json declares ${JSON.stringify(Object.keys(modelsDoc.providers ?? {}))})`);
  const nextPort = Math.max(...Object.values(store.providers).map((e) => e.port)) + 1;
  assert(Number.isInteger(nextPort) && nextPort >= 1024, `the next free port follows the store's highest listener port (store ports read ${JSON.stringify(Object.values(store.providers).map((e) => e.port))}, next port reads ${nextPort})`);
  const added = [];
  missing.forEach((name, i) => {
    const entry = deriveProviderEntry(name, modelsDoc.providers[name], nextPort + i);
    if (entry.apiKeyEnv && !envMap[entry.apiKeyEnv]) {
      throw new ProxyConfigError(`provider '${name}' needs ${entry.apiKeyEnv} in ${envPath} — paste the real key (unquoted) first, then re-run`);
    }
    store.providers[name] = entry;
    added.push(name);
  });
  assert(added.length === missing.length && added.every((name) => store.providers[name]), `every missing provider lands in the store (missing read ${JSON.stringify(missing)}, added read ${JSON.stringify(added)})`);
  return added;
}

function migrateExistingStore({ storeDir, storeFile, modelsDoc, envMap, envPath }) {
  assert(typeof envMap === "object" && envMap !== null, `the existing-store path maps env names to values (got ${typeof envMap})`);
  const store = loadStore(storeDir);
  const keys = loadKeys(storeDir);
  chmodSync(storeFile, 0o600);
  chmodSync(join(storeDir, "provider-keys.env"), 0o600);
  const added = extendStoreWithMissing({ modelsDoc, envMap, envPath, store });
  const updatedKeys = [];
  for (const entry of Object.values(store.providers)) {
    if (!entry.apiKeyEnv) continue;
    const envValue = envMap[entry.apiKeyEnv];
    if (!envValue || envValue === keys[entry.apiKeyEnv]) continue;
    keys[entry.apiKeyEnv] = envValue;
    updatedKeys.push(entry.apiKeyEnv);
  }
  const keyless = Object.values(store.providers).filter((e) => !e.apiKeyEnv);
  assert(keyless.every((e) => !updatedKeys.some((k) => k === e.apiKeyEnv)), `a keyless provider is never given an updated key (keyless providers read ${JSON.stringify(keyless.map((e) => e.apiKeyEnv))}, updated keys read ${JSON.stringify(updatedKeys)}, the store maps ${JSON.stringify(Object.keys(keys).length)} names and the env file ${JSON.stringify(Object.keys(envMap).length)})`);
  assert(
    updatedKeys.every((k) => keys[k] === envMap[k] && Object.values(store.providers).some((e) => e.apiKeyEnv === k)),
    `every updated key belongs to a provider and carries the env file's value (updated keys read ${JSON.stringify(updatedKeys)}, the store maps ${JSON.stringify(Object.fromEntries(updatedKeys.map((k) => [k, keys[k]])))} and the env file reads ${JSON.stringify(Object.fromEntries(updatedKeys.map((k) => [k, envMap[k]])))})`,
  );
  return { store, keys, updatedKeys, added, fresh: false };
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
  const requiredNames = Object.values(store.providers).map((e) => e.apiKeyEnv).filter(Boolean);
  assert(requiredNames.every((k) => Boolean(keys[k])), `every derived provider's key arrives non-empty (required ${JSON.stringify(requiredNames)} read ${JSON.stringify(requiredNames.map((k) => Boolean(keys[k])))})`);
  assert(
    Object.keys(keys).every((k) => requiredNames.includes(k)),
    `no key outside the derived providers' apiKeyEnv names reaches the store (the derived store declares ${JSON.stringify(Object.values(store.providers).map((e) => e.apiKeyEnv ?? "keyless"))} and the written keys read ${JSON.stringify(Object.keys(keys))})`,
  );
  return { store, keys, updatedKeys: [], added: [], fresh: true };
}

function isCommentOrBlank(line) {
  const trimmed = line.trim();
  assert(typeof line === "string", `a line of the env file arrives as text (got ${typeof line})`);
  const comment = trimmed.startsWith("#");
  assert(typeof comment === "boolean", "a line is a comment or it is not");
  return comment || trimmed.length === 0;
}

function scopedEnvLines(envText, envKeyNames) {
  assert(typeof envText === "string", `the scoping judges the env file's text (got ${typeof envText})`);
  assert(Array.isArray(envKeyNames), `the scoping drops a list of env key names (got ${JSON.stringify(envKeyNames)})`);
  const lines = envText.split("\n").filter((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) return true;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) return true;
    return !envKeyNames.includes(trimmed.slice(0, eq).trim());
  });
  const sourceComments = envText.split("\n").filter(isCommentOrBlank).length;
  const keptComments = lines.join("\n").split("\n").filter(isCommentOrBlank).length;
  assert(sourceComments === keptComments, "comment and blank lines survive the scoping");
  const scopedAwaySurvivors = lines.filter((line) => {
    const trimmed = line.trim();
    const eq = trimmed.indexOf("=");
    return eq > 0 && envKeyNames.includes(trimmed.slice(0, eq).trim());
  });
  assert(scopedAwaySurvivors.length === 0, "no scoped-away key name survives a surviving line");
  return lines;
}

function migratePlan({ storeDir, dryRun, store, envMap, updatedKeys, added, fresh, proxiedModels, modelsDoc }) {
  const ports = Object.values(store.providers).map((e) => e.port);
  assert(new Set(ports).size === ports.length, "no two providers in a planned store share a listener port");
  const envKeyNames = storeEnvKeyNames(store);
  const plan = {
    storeDir,
    fresh,
    dryRun,
    providers: Object.keys(store.providers),
    added,
    removedEnvKeys: envKeyNames.filter((k) => Boolean(envMap[k])),
    updatedKeys,
    modelsRewritten: JSON.stringify(proxiedModels) !== JSON.stringify(modelsDoc),
  };
  assert(
    plan.removedEnvKeys.every((k) => envKeyNames.includes(k) && Boolean(envMap[k])),
    `a removed env key is one the store declares and the env file supplies (removed read ${JSON.stringify(plan.removedEnvKeys)}, the store declares ${JSON.stringify(envKeyNames)} and the env file supplies ${JSON.stringify(Object.keys(envMap))})`,
  );
  assert(plan.providers.every((name) => Boolean(store.providers[name])), `every planned provider name resolves in the store (planned ${JSON.stringify(plan.providers)} against ${JSON.stringify(Object.keys(store.providers))})`);
  return plan;
}

function writeMigration({ storeDir, store, keys, updatedKeys, added, fresh, envPath, modelsPath, proxiedModels, envText, scopedLines }) {
  assert(typeof envText === "string" && envText.length > 0, `the migration writes over a non-empty env text (got ${typeof envText} of ${typeof envText === "string" ? envText.length : "-"} characters)`);
  assert(Array.isArray(scopedLines), `the migration writes the env file from an array of surviving lines (got ${typeof scopedLines} of ${Array.isArray(scopedLines) ? scopedLines.length : "-"} lines)`);
  if (fresh || added.length) {
    writeStore(storeDir, store, keys);
  } else if (updatedKeys.length) {    writeKeysFile(storeDir, keys);
  }
  if (scopedLines.join("\n") !== envText) {
    const envBackup = join(storeDir, ".env.pre-proxy.bak");
    writeFileSync(envBackup, envText, { mode: 0o600 });
    chmodSync(envBackup, 0o600);
  }
  writeFileSync(modelsPath, JSON.stringify(proxiedModels, null, 2) + "\n", { mode: statSync(modelsPath).mode & 0o777 });
  writeFileSync(envPath, scopedLines.join("\n"), { mode: statSync(envPath).mode & 0o777 });
  assert(
    readFileSync(envPath, "utf8") === scopedLines.join("\n"),
    "the env file on disk carries exactly the scoped lines",
  );
}

export function migrate(opts = {}) {
  const ctx = resolveMigrateInputs(opts);
  const { store, keys, updatedKeys, added, fresh } = existsSync(ctx.storeFile)
    ? migrateExistingStore(ctx)
    : deriveMigratedStore({ ...ctx, opts });
  const proxiedModels = proxyModelsDoc(ctx.modelsDoc, store);
  const scopedLines = scopedEnvLines(ctx.envText, storeEnvKeyNames(store));
  const plan = migratePlan({ storeDir: ctx.storeDir, dryRun: ctx.dryRun, store, envMap: ctx.envMap, updatedKeys, added, fresh, proxiedModels, modelsDoc: ctx.modelsDoc });
  if (ctx.dryRun) return plan;
  writeMigration({ storeDir: ctx.storeDir, store, keys, updatedKeys, added, fresh, envPath: ctx.envPath, modelsPath: ctx.modelsPath, proxiedModels, envText: ctx.envText, scopedLines });
  assert(existsSync(ctx.storeFile), `a non-dry-run migrate leaves the provider store on disk (${JSON.stringify(ctx.storeFile)} is missing)`);
  const writtenKeyNames = storeEnvKeyNames(store);
  const scopedAwayWritten = readFileSync(ctx.envPath, "utf8").split("\n").filter((line) => {
    const eq = line.trim().indexOf("=");
    return eq > 0 && writtenKeyNames.includes(line.trim().slice(0, eq).trim());
  });
  assert(scopedAwayWritten.length === 0, "the written env file carries none of the store's key names");
  return plan;
}

function resolveRederiveInputs(opts) {
  assert(typeof opts === "object" && opts !== null, `rederive resolves its inputs from an options object (got ${typeof opts})`);
  if (!opts.modelsPath || !opts.outPath) throw new ProxyConfigError("rederive needs --models and --out paths — the picked host provider set and the sandbox models file the rewrite lands in");
  if (opts.outPath === opts.modelsPath) throw new ProxyConfigError(`rederive refuses --out === --models (${JSON.stringify(opts.modelsPath)}) — the picked host set and the sandbox models file are two files, and the rewrite must never overwrite the set it derived from`);
  const { modelsPath, storeDir, modelsDoc } = readModelsInputs(opts, { command: "rederive", needs: "rederive needs --models and --out paths" });
  assert(modelsPath === opts.modelsPath, `the rederive reads the picked set it was handed (got ${JSON.stringify(modelsPath)} for ${JSON.stringify(opts.modelsPath)})`);
  return { modelsPath, storeDir, modelsDoc, outPath: opts.outPath };
}

export function rederive(opts = {}) {
  const ctx = resolveRederiveInputs(opts);
  const old = loadStore(ctx.storeDir);
  const keys = loadKeys(ctx.storeDir);
  const store = deriveStoreFromModels(ctx.modelsDoc, { image: old.image, portBase: old.portBase });
  const missing = Object.entries(store.providers).filter(([, entry]) => entry.apiKeyEnv && !keys[entry.apiKeyEnv]);
  if (missing.length) {
    const names = missing.map(([name]) => name).join("', '");
    const keyNames = missing.map(([, entry]) => entry.apiKeyEnv).join(", ");
    throw new ProxyConfigError(`provider '${names}' needs a key the store does not hold (${keyNames}) — paste each KEY=value (unquoted) into ${join(ctx.storeDir, "provider-keys.env")} (0600, outside the repo), or re-run bin/bootstrap-store.sh, then re-run; rederive preserves the store's keys and never invents one`);
  }
  const proxiedModels = proxyModelsDoc(ctx.modelsDoc, store);
  writeStore(ctx.storeDir, store, keys);
  const writtenKeys = loadKeys(ctx.storeDir);
  assert(Object.keys(keys).every((k) => writtenKeys[k] === keys[k]), `every key the rederive preserved still carries its stored value (preserved ${JSON.stringify(Object.keys(keys))}, written ${JSON.stringify(Object.keys(writtenKeys))})`);
  const mode = existsSync(ctx.outPath) ? statSync(ctx.outPath).mode & 0o777 : 0o644;
  writeFileSync(ctx.outPath, JSON.stringify(proxiedModels, null, 2) + "\n", { mode });
  assert(existsSync(join(ctx.storeDir, "providers.json")), `a rederive leaves the re-derived store on disk (${join(ctx.storeDir, "providers.json")} is missing)`);
  return { storeDir: ctx.storeDir, outPath: ctx.outPath, providers: Object.keys(store.providers), preservedKeys: Object.keys(keys) };
}
