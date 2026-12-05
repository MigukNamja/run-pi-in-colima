import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ProxyConfigError, parseEnvText, resolveStoreDir } from "./proxylifecycle-shared.mjs";
import { deriveStoreFromModels } from "./proxylifecycle-derive.mjs";
import { loadStore, loadKeys, resolveToHostFlags } from "./proxylifecycle-store.mjs";
import { haproxyConfig } from "./proxylifecycle-config.mjs";
import { haproxyValidate } from "./proxylifecycle-validate.mjs";
import { reapOrphans } from "./proxylifecycle-docker.mjs";
import { migrate } from "./proxylifecycle-migrate.mjs";
import { bootstrap } from "./proxylifecycle-bootstrap.mjs";
import { proxySmoke } from "./proxylifecycle-smoke.mjs";
import { checkForwards } from "../forwards.mjs";

export function cliFlagReader(rest) {
  return (name) => {
    const i = rest.indexOf(`--${name}`);
    return i >= 0 ? rest[i + 1] : undefined;
  };
}

function cliMigrate(rest, flag) {
  const plan = migrate({
    modelsPath: flag("models"),
    envPath: flag("env"),
    storeDir: flag("store-dir"),
    dryRun: rest.includes("--dry-run"),
    image: flag("image"),
  });
  process.stdout.write(`migrate${plan.dryRun ? " (dry-run, nothing written)" : ""}: store ${plan.fresh ? "created" : plan.updatedKeys.length ? "extended" : "verified"} at ${plan.storeDir}; providers [${plan.providers.join(", ")}]; env keys removed [${plan.removedEnvKeys.join(", ") || "none"}]${plan.updatedKeys.length ? `; store keys updated from the env file [${plan.updatedKeys.join(", ")}]` : ""}; models.json ${plan.modelsRewritten ? "rewritten to proxy mode" : "already proxy mode"}\n`);
  return 0;
}

function cliBootstrap(rest, flag) {
  const plan = bootstrap({
    modelsPath: flag("models"),
    storeDir: flag("store-dir"),
    rederive: rest.includes("--rederive"),
    printRequiredKeys: rest.includes("--print-required-keys"),
    image: flag("image"),
  });
  if (plan.printOnly) {
    process.stderr.write(`bootstrap pre-check OK: providers [${plan.providers.join(", ")}]; keys needed [${plan.requiredKeys.join(", ") || "none — every provider is keyless"}]\n`);
  } else {
    process.stdout.write(`bootstrap${plan.rederived ? " (--rederive)" : ""}: store created at ${plan.storeDir}; providers [${plan.providers.join(", ")}]; keys written [${plan.requiredKeys.join(", ") || "none"}]; models.json rewritten to proxy mode; next step bin/tui.sh\n`);
  }
  return 0;
}

function cliCheck(rest, flag) {
  const store = loadStore(flag("store-dir"));
  loadKeys(flag("store-dir"));
  process.stdout.write(`check OK: ${Object.keys(store.providers).length} provider(s) [${Object.keys(store.providers).join(", ")}]\n`);
  return 0;
}

function cliPrintConfig(rest, flag) {
  const store = loadStore(flag("store-dir"));
  const keys = loadKeys(flag("store-dir"));
  process.stdout.write(haproxyConfig(store, keys));
  return 0;
}

function cliValidateInputs(flag) {
  const modelsPath = flag("models");
  if (modelsPath) {
    if (!flag("env")) throw new ProxyConfigError("derive-mode validate needs --env alongside --models (the candidate config injects keys from the env text)");
    return {
      store: deriveStoreFromModels(JSON.parse(readFileSync(modelsPath, "utf8")), { image: flag("image") }),
      keys: parseEnvText(readFileSync(flag("env"), "utf8")),
      modelsPath,
    };
  }
  return {
    store: loadStore(flag("store-dir")),
    keys: loadKeys(flag("store-dir")),
    modelsPath,
  };
}

function cliValidate(rest, flag) {
  const { store, keys, modelsPath } = cliValidateInputs(flag);
  const res = haproxyValidate(haproxyConfig(store, keys), { addHostFlags: resolveToHostFlags(store), envFile: flag("env-file") ?? (modelsPath ? undefined : join(resolveStoreDir(flag("store-dir")), "provider-keys.env")) });
  process.stdout.write(`validate OK via ${res.tool} (HAProxy ${res.version}${flag("env-file") || !modelsPath ? ", env-file expansion exercised" : ""}): ${Object.keys(store.providers).length} listener(s) parse clean\n`);
  return 0;
}

function cliSmokeProbeLine(p) {
  const verdict = p.ok ? "PASS" : p.code !== undefined && p.code >= 500 ? "DEGRADED" : "FAIL";
  const status = p.code !== undefined ? ` (HTTP ${p.code})` : " (no HTTP status — unreachable or unparseable)";
  return `probe ${p.url} (${p.provider}) → ${verdict}${status}`;
}

function cliSmokeFailureBanner(r) {
  return r.degraded
    ? "a 5xx came back — a listener is up but its upstream path is broken; do NOT proceed to the TUI\n"
    : "at least one listener did not answer 2xx on /v1/models — do NOT proceed to the TUI\n";
}

export async function cliSmoke(rest, flag, smokeFn = proxySmoke) {
  const r = await smokeFn({ storeDir: flag("store-dir"), keep: rest.includes("--keep") });
  process.stdout.write(`smoke: config certified via ${r.cert.tool} (HAProxy ${r.cert.version}, env-file expansion exercised)\n`);
  for (const p of r.probes) {
    process.stdout.write(`${cliSmokeProbeLine(p)}\n`);
  }
  if (r.ok) return 0;
  for (const p of r.probes) {
    if (!p.ok) process.stdout.write(`${p.url} output:\n${p.output.trim() || "(no probe output)"}\n`);
  }
  process.stdout.write(cliSmokeFailureBanner(r));
  process.stdout.write(`sidecar state: ${r.sidecarState || "unknown"}\nsidecar logs:\n${r.sidecarLogs || "(empty)"}\n`);
  return 1;
}

function cliCheckForwards(rest, flag) {
  const forwards = checkForwards({ storeDir: flag("store-dir") });
  process.stdout.write(`forwards OK (${join(resolveStoreDir(flag("store-dir")), "forwards.env")}): ${Object.keys(forwards).join(", ")}\n`);
  return 0;
}

function cliReap() {
  const removed = reapOrphans({});
  process.stdout.write(`reap: removed ${removed.containers.length} container(s), ${removed.networks.length} network(s)\n`);
  return 0;
}

const CLI_RUNNERS = {
  migrate: cliMigrate,
  bootstrap: cliBootstrap,
  check: cliCheck,
  "print-config": cliPrintConfig,
  validate: cliValidate,
  smoke: cliSmoke,
  "check-forwards": cliCheckForwards,
  reap: cliReap,
};

export async function runCli(argv) {
  const [cmd, ...rest] = argv;
  if (!Object.hasOwn(CLI_RUNNERS, cmd)) {
    process.stderr.write("usage: proxylifecycle.mjs <migrate|bootstrap|check|check-forwards|validate|print-config|smoke|reap> [--models PATH --env PATH | --store-dir DIR] [--dry-run]\n");
    return 2;
  }
  return CLI_RUNNERS[cmd](rest, cliFlagReader(rest));
}
