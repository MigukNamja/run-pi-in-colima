import assert from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ProxyConfigError, parseEnvText, resolveStoreDir } from "./proxylifecycle-shared.mjs";
import { deriveStoreFromModels } from "./proxylifecycle-derive.mjs";
import { loadStore, loadKeys, resolveToHostFlags } from "./proxylifecycle-store.mjs";
import { haproxyConfig } from "./proxylifecycle-config.mjs";
import { haproxyValidate } from "./proxylifecycle-validate.mjs";
import { reapOrphans } from "./proxylifecycle-docker.mjs";
import { migrate, rederive } from "./proxylifecycle-migrate.mjs";
import { bootstrap } from "./proxylifecycle-bootstrap.mjs";
import { proxySmoke } from "./proxylifecycle-smoke.mjs";
import { checkForwards } from "../forwards.mjs";

export function cliFlagReader(rest) {
  assert(Array.isArray(rest), `the flag reader walks the argv words that follow the command (got ${typeof rest})`);
  return (name) => {
    assert(typeof name === "string" && name.length > 0, `the flag lookup names a flag (got ${JSON.stringify(name)})`);
    const i = rest.indexOf(`--${name}`);
    const value = i >= 0 ? rest[i + 1] : undefined;
    assert(value === undefined || typeof value === "string", "a flag value the reader returns is text or absent");
    return value;
  };
}

function cliMigrate(rest, flag) {
  const dryRun = rest.includes("--dry-run");
  const plan = migrate({
    modelsPath: flag("models"),
    envPath: flag("env"),
    storeDir: flag("store-dir"),
    dryRun,
    image: flag("image"),
  });
  assert(plan.dryRun === dryRun, "the migration reports the dry-run the caller asked for");
  assert(typeof plan.storeDir === "string" && plan.storeDir.length > 0, `the migration reports the store it acted on (got ${JSON.stringify(plan.storeDir)})`);
  process.stdout.write(`migrate${plan.dryRun ? " (dry-run, nothing written)" : ""}: store ${plan.fresh ? "created" : plan.updatedKeys.length || plan.added.length ? "extended" : "verified"} at ${plan.storeDir}; providers [${plan.providers.join(", ")}]; env keys removed [${plan.removedEnvKeys.join(", ") || "none"}]${plan.added.length ? `; providers added [${plan.added.join(", ")}]` : ""}${plan.updatedKeys.length ? `; store keys updated from the env file [${plan.updatedKeys.join(", ")}]` : ""}; models.json ${plan.modelsRewritten ? "rewritten to proxy mode" : "already proxy mode"}\n`);
  return 0;
}

function cliRederive(rest, flag) {
  const plan = rederive({ modelsPath: flag("models"), storeDir: flag("store-dir"), outPath: flag("out") });
  assert(typeof plan.storeDir === "string" && plan.storeDir.length > 0, `the rederive reports the store it re-derived (got ${JSON.stringify(plan.storeDir)})`);
  assert(Array.isArray(plan.providers) && plan.providers.length > 0, `the rederive covers the providers the picked set declares (got ${plan.providers?.length})`);
  process.stdout.write(`rederive: store re-derived at ${plan.storeDir} from the picked host set; providers [${plan.providers.join(", ")}]; keys preserved [${plan.preservedKeys.join(", ") || "none — every provider is keyless"}]; ${plan.outPath} rewritten to proxy mode\n`);
  return 0;
}

function cliBootstrap(rest, flag) {
  const printRequiredKeys = rest.includes("--print-required-keys");
  const plan = bootstrap({
    modelsPath: flag("models"),
    storeDir: flag("store-dir"),
    rederive: rest.includes("--rederive"),
    printRequiredKeys,
    image: flag("image"),
  });
  assert(Boolean(plan.printOnly) === printRequiredKeys, "the bootstrap plan prints keys only when asked to");
  assert(plan.providers.length > 0, `the bootstrap plan covers the providers the models file declares (got ${plan.providers.length})`);
  if (plan.printOnly) {
    process.stderr.write(`bootstrap pre-check OK: providers [${plan.providers.join(", ")}]; keys needed [${plan.requiredKeys.join(", ") || "none — every provider is keyless"}]\n`);
  } else {
    process.stdout.write(`bootstrap${plan.rederived ? " (--rederive)" : ""}: store created at ${plan.storeDir}; providers [${plan.providers.join(", ")}]; keys written [${plan.requiredKeys.join(", ") || "none"}]; models.json rewritten to proxy mode; next step bin/tui.sh\n`);
  }
  return 0;
}

function cliCheck(rest, flag) {
  const storeDir = flag("store-dir");
  const store = loadStore(storeDir);
  const keys = loadKeys(storeDir);
  assert(store.version === 1, "the checked store is the version-1 store the sidecar reads");
  assert(Object.values(keys).every((v) => Boolean(v)), "every key the check loads carries a value");
  process.stdout.write(`check OK: ${Object.keys(store.providers).length} provider(s) [${Object.keys(store.providers).join(", ")}]\n`);
  return 0;
}

function cliPrintConfig(rest, flag) {
  const storeDir = flag("store-dir");
  const store = loadStore(storeDir);
  const keys = loadKeys(storeDir);
  const config = haproxyConfig(store, keys);
  const listenBlocks = config.split("listen p_").length - 1;
  assert(
    listenBlocks === Object.keys(store.providers).length,
    "the printed config carries exactly one listen block per provider; the store is the input, so pass a store whose provider count is the config you expect to print",
  );
  assert(
    Object.values(store.providers).every((e) => config.includes(`bind *:${e.port}`)),
    "every provider's listener port is bound in the printed config; the store is the input, so pass a store whose providers are the ones this config was rendered from",
  );
  process.stdout.write(config);
  return 0;
}

function cliValidateInputs(flag) {
  const modelsPath = flag("models");
  if (modelsPath) {
    if (!flag("env")) throw new ProxyConfigError("derive-mode validate needs --env alongside --models (the candidate config injects keys from the env text)");
    const modelsDoc = JSON.parse(readFileSync(modelsPath, "utf8"));
    const derived = {
      store: deriveStoreFromModels(modelsDoc, { image: flag("image") }),
      keys: parseEnvText(readFileSync(flag("env"), "utf8")),
      modelsPath,
    };
    assert(Object.keys(derived.store.providers).every((n) => Object.hasOwn(modelsDoc.providers, n)), `every derived provider comes from the candidate models file (${Object.keys(modelsDoc.providers).join(", ") || "none"})`);
    return derived;
  }
  const stored = {
    store: loadStore(flag("store-dir")),
    keys: loadKeys(flag("store-dir")),
    modelsPath,
  };
  assert(!stored.modelsPath, "store-mode validate reads the store, not a candidate models file");
  return stored;
}

function cliValidate(rest, flag) {
  const { store, keys, modelsPath } = cliValidateInputs(flag);
  const res = haproxyValidate(haproxyConfig(store, keys), { addHostFlags: resolveToHostFlags(store), envFile: flag("env-file") ?? (modelsPath ? undefined : join(resolveStoreDir(flag("store-dir")), "provider-keys.env")) });
  assert(res.tool === "haproxy" || res.tool === "docker", "the config is certified by a haproxy binary or by the pinned image");
  assert(typeof res.version === "string" && res.version.length > 0, `the validate run names the version it certified against (got ${JSON.stringify(res.version)})`);
  process.stdout.write(`validate OK via ${res.tool} (HAProxy ${res.version}${flag("env-file") || !modelsPath ? ", env-file expansion exercised" : ""}): ${Object.keys(store.providers).length} listener(s) parse clean\n`);
  return 0;
}

function cliSmokeProbeLine(p) {
  assert(typeof p.url === "string" && p.url.length > 0, `a probe line names the URL it probed (got ${JSON.stringify(p.url)})`);
  const verdict = p.ok ? "PASS" : p.code !== undefined && p.code >= 500 ? "DEGRADED" : "FAIL";
  const status = p.code !== undefined ? ` (HTTP ${p.code})` : " (no HTTP status — unreachable or unparseable)";
  const line = `probe ${p.url} (${p.provider}) → ${verdict}${status}`;
  assert(p.ok === line.includes("PASS"), "a passing probe is the only probe labelled PASS");
  assert(line.includes("DEGRADED") === (p.code !== undefined && p.code >= 500 && !p.ok), "DEGRADED is reserved for a 5xx answer");
  return line;
}

function cliSmokeFailureOutput(p) {
  assert(typeof p.output === "string", `a failing probe carries captured output as text (got ${typeof p.output})`);
  const output = p.output.trim();
  const line = `${p.url} output:\n${output || "(no probe output)"}\n`;
  assert(line.startsWith(`${p.url} output:`) && line.endsWith("\n"), `a failing probe's dump opens with its URL ${p.url} and closes with a newline`);
  return line;
}

function cliSmokeFailureBanner(r) {
  assert(typeof r.degraded === "boolean", "the failure banner is chosen from a known degraded flag");
  const banner = r.degraded
    ? "a 5xx came back — a listener is up but its upstream path is broken; do NOT proceed to the TUI\n"
    : "at least one listener did not answer 2xx on /v1/models — do NOT proceed to the TUI\n";
  assert(banner.includes("do NOT proceed to the TUI"), "a failed smoke never tells the operator to proceed");
  assert(banner.startsWith("a 5xx") === Boolean(r.degraded), "the banner names the failure mode the run actually hit");
  return banner;
}

export async function cliSmoke(rest, flag, smokeFn = proxySmoke) {
  assert(typeof smokeFn === "function", "the smoke run goes through a smoke function");
  const r = await smokeFn({ storeDir: flag("store-dir"), keep: rest.includes("--keep") });
  assert(Array.isArray(r.probes), `the smoke run reports a list of probes (got ${typeof r.probes})`);
  process.stdout.write(`smoke: config certified via ${r.cert.tool} (HAProxy ${r.cert.version}, env-file expansion exercised)\n`);
  for (const p of r.probes) {
    process.stdout.write(`${cliSmokeProbeLine(p)}\n`);
  }
  if (r.ok) {
    assert(r.probes.every((p) => p.ok), "a passing smoke reports every probe passing");
    return 0;
  }
  for (const p of r.probes) {
    if (!p.ok) process.stdout.write(cliSmokeFailureOutput(p));
  }
  process.stdout.write(cliSmokeFailureBanner(r));
  process.stdout.write(`sidecar state: ${r.sidecarState || "unknown"}\nsidecar logs:\n${r.sidecarLogs || "(empty)"}\n`);
  return 1;
}

function cliCheckForwards(rest, flag) {
  const forwards = checkForwards({ storeDir: flag("store-dir") });
  assert(Object.values(forwards).every((v) => Boolean(v)), "every reported forward carries a value");
  assert(Object.keys(forwards).length > 0, `the forwards check reports the forwards it verified (got ${Object.keys(forwards).join(", ") || "none"})`);
  process.stdout.write(`forwards OK (${join(resolveStoreDir(flag("store-dir")), "forwards.env")}): ${Object.keys(forwards).join(", ")}\n`);
  return 0;
}

function cliReap() {
  const removed = reapOrphans({});
  assert(Array.isArray(removed.containers) && Array.isArray(removed.networks), `the reap reports containers and networks separately (containers ${typeof removed.containers}, networks ${typeof removed.networks})`);
  assert(removed.containers.every((id) => typeof id === "string" && id.length > 0), "every reaped container is named by its id");
  const failed = [...removed.failed.containers, ...removed.failed.networks];
  assert(failed.every((name) => typeof name === "string" && name.length > 0), `every failed removal is named by a non-empty id, got ${JSON.stringify(failed)}`);
  process.stdout.write(`reap: removed ${removed.containers.length} container(s), ${removed.networks.length} network(s)` + (failed.length ? `; could not remove ${failed.length} (${failed.join(", ")}) — re-run the reap, or remove them by hand with docker rm -f / docker network rm` : "") + "\n");
  return 0;
}

const CLI_RUNNERS = {
  migrate: cliMigrate,
  rederive: cliRederive,
  bootstrap: cliBootstrap,
  check: cliCheck,
  "print-config": cliPrintConfig,
  validate: cliValidate,
  smoke: cliSmoke,
  "check-forwards": cliCheckForwards,
  reap: cliReap,
};

export async function runProxylifecycleCli(argv) {
  assert(Array.isArray(argv), `the CLI runs on an argv array (got ${typeof argv})`);
  const [cmd, ...rest] = argv;
  if (!Object.hasOwn(CLI_RUNNERS, cmd)) {
    process.stderr.write("usage: proxylifecycle.mjs <migrate|rederive|bootstrap|check|check-forwards|validate|print-config|smoke|reap> [--models PATH --env PATH --out PATH | --store-dir DIR] [--dry-run]\n");
    return 2;
  }
  const exit = await CLI_RUNNERS[cmd](rest, cliFlagReader(rest));
  assert(Number.isInteger(exit) && exit >= 0 && exit <= 2, `every command exits with a status the shell understands (got ${JSON.stringify(exit)})`);
  return exit;
}
