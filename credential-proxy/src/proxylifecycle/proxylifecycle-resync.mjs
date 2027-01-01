import assert from "node:assert";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { NETWORK_ALIAS, ProxyConfigError } from "./proxylifecycle-shared.mjs";
import { deriveStoreFromModels, proxyModelsDoc, proxyShapeHost, readModelsInputs, requireProvidersMap } from "./proxylifecycle-derive.mjs";
import { loadKeys, loadStore, storeEnvKeyNames, writePrivateFile } from "./proxylifecycle-store.mjs";

const RESYNC_NEEDS = "resync needs --models <path> (a pre-proxy models.json translated from the host pi config) and --store-dir <dir> (the live credential-proxy store it re-derives)";

function refuseProxyShapedModels({ modelsPath, providers }) {
  assert(typeof modelsPath === "string" && modelsPath.length > 0, `the proxy-shape refusal names the models file it inspected (got ${JSON.stringify(modelsPath)})`);
  for (const [name, p] of Object.entries(providers)) {
    if (proxyShapeHost(p?.baseUrl) !== NETWORK_ALIAS) continue;
    throw new ProxyConfigError(`${modelsPath} is already proxy-shaped (provider '${name}' baseUrl points at ${NETWORK_ALIAS}) — resync re-derives from a pre-proxy models.json; point it at the host pi config (~/.pi/agent/models.json) translation, not the sandbox copy, then re-run`);
  }
  assert(
    Object.values(providers).every((p) => proxyShapeHost(p?.baseUrl) !== NETWORK_ALIAS),
    `a surviving provider set carries no proxy-shaped base URL (got ${JSON.stringify(Object.entries(providers).map(([k, p]) => [k, proxyShapeHost(p?.baseUrl)]))} against the ${NETWORK_ALIAS} alias)`,
  );
}

export function resync(opts = {}) {
  assert(typeof opts === "object" && opts !== null, `resync needs an options object (got ${typeof opts})`);
  if (opts.portBase !== undefined) {
    assert(Number.isInteger(opts.portBase) && opts.portBase > 0, `an explicit port base is a positive integer (got ${JSON.stringify(opts.portBase)})`);
  }
  const { modelsPath, storeDir, modelsDoc, storeFile } = readModelsInputs(opts, { command: "resync", needs: RESYNC_NEEDS });
  const providers = requireProvidersMap(modelsDoc, {
    refuse: `${modelsPath} has no providers object — resync re-derives the store from it; pass a pre-proxy models.json, then re-run`,
  });
  refuseProxyShapedModels({ modelsPath, providers });

  if (!existsSync(storeFile)) {
    throw new ProxyConfigError(`no credential-proxy store at ${storeFile} — resync re-derives a live store and never creates one; establish it first with bin/bootstrap-store.sh (a fresh host) or bin/migrate-proxy-stage1.sh, then re-run`);
  }
  const existing = loadStore(storeDir);
  const store = deriveStoreFromModels(modelsDoc, { image: opts.image ?? existing.image, portBase: opts.portBase ?? existing.portBase });
  const required = storeEnvKeyNames(store);
  const keys = required.length > 0 ? loadKeys(storeDir) : {};
  const missing = required.filter((k) => !keys[k]);
  if (missing.length > 0) {
    throw new ProxyConfigError(`resync would leave providers without keys: ${missing.join(", ")} — add each as NAME=value (unquoted) to ${join(storeDir, "provider-keys.env")}, then re-run; resync preserves the store's keys and never invents or replaces one`);
  }

  const proxiedModels = proxyModelsDoc(modelsDoc, store);
  assert(proxiedModels?.providers !== undefined, "the proxied models doc still carries its providers");

  if (opts.dryRun) {
    return { storeDir, modelsPath, dryRun: true, providers: Object.keys(store.providers), requiredKeys: required, modelsRewritten: false, storeRewritten: false };
  }

  writeFileSync(modelsPath, JSON.stringify(proxiedModels, null, 2) + "\n", { mode: statSync(modelsPath).mode & 0o777 });
  writePrivateFile(storeFile, JSON.stringify(store, null, 2) + "\n");

  assert(existsSync(storeFile), `a committed resync leaves the store file behind at ${storeFile}`);
  assert(JSON.parse(readFileSync(modelsPath, "utf8")).providers !== undefined, "the rewritten models doc still carries its providers");
  return { storeDir, modelsPath, dryRun: false, providers: Object.keys(store.providers), requiredKeys: required, modelsRewritten: true, storeRewritten: true };
}

if (process.argv[1] && process.argv[1].endsWith("proxylifecycle-resync.mjs")) {
  try {
    const argv = process.argv.slice(2);
    const flag = (name) => {
      assert(typeof name === "string" && name.length > 0, `the resync flag lookup names a flag (got ${JSON.stringify(name)})`);
      const i = argv.indexOf(`--${name}`);
      const value = i >= 0 && i + 1 < argv.length ? argv[i + 1] : undefined;
      assert(value === undefined || typeof value === "string", "a resync flag value the reader returns is text or absent");
      return value;
    };
    const numFlag = (name) => {
      const raw = flag(name);
      assert(raw === undefined || /^\d+$/.test(raw), `the resync numeric flag --${name} is digits or absent (got ${JSON.stringify(raw)})`);
      const value = raw === undefined ? undefined : Number(raw);
      assert(value === undefined || Number.isInteger(value), `the resync numeric flag --${name} parses to an integer (got ${JSON.stringify(raw)})`);
      return value;
    };
    const plan = resync({
      modelsPath: flag("models"),
      storeDir: flag("store-dir"),
      image: flag("image"),
      portBase: numFlag("port-base"),
      dryRun: argv.includes("--dry-run"),
    });
    assert(Array.isArray(plan.providers), `the resync report lists the re-derived providers as an array (got ${typeof plan.providers})`);
    const mode = plan.dryRun ? "dry-run (nothing written)" : "committed";
    process.stdout.write(`resync ${mode}: store re-derived at ${plan.storeDir}; providers [${plan.providers.join(", ")}]; keys preserved [${plan.requiredKeys.join(", ") || "none — every provider is keyless"}]; models.json ${plan.modelsRewritten ? "rewritten to proxy mode" : "left untouched"}\n`);
  } catch (e) {
    process.stderr.write(`${e?.message ?? e}\n`);
    process.exitCode = 1;
  }
}