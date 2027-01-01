export {
  DEFAULT_PORT_BASE,
  DEFAULT_STORE_DIR,
  HAPROXY_IMAGE,
  HAPROXY_MIN_VERSION,
  KEYLESS_SENTINEL,
  NETWORK_ALIAS,
  PROXY_LABEL,
  PROXY_LABEL_STAGE,
  PROXY_LABEL_START,
  REAP_MIN_AGE_MS,
  ProxyConfigError,
  assignPorts,
  isLocalUpstream,
  parseEnvText,
  resolveStoreDir,
} from "./proxylifecycle-shared.mjs";
export { deriveStoreFromModels, proxyModelsDoc } from "./proxylifecycle-derive.mjs";
export { loadKeys, loadStore } from "./proxylifecycle-store.mjs";
export { GITHUB_PLAIN_PORT, GITHUB_SENTINEL, GITHUB_TLS_PORT, GITHUB_TOKEN_NAME, githubClientEnv } from "./proxylifecycle-github.mjs";
export { GH_RW_ALIAS, GH_RW_CA_SANDBOX_PATH, GH_RW_ENV_FILE, GH_RW_TOKEN_NAME } from "./proxylifecycle-shared.mjs";
export { assertObsidianMembership, assertNoObsidianRoute, loadObsidianKeys, obsidianClientEnv, obsidianConfig } from "./proxylifecycle-obsidian.mjs";
export { assertGhRwMembership, assertNoGhRwRoute, ghrwClientEnv, ghrwConfig, loadGhRwKeys, repoSlugFromRemote } from "./proxylifecycle-ghrw.mjs";
export { EGRESS_ALIAS, EGRESS_PORT } from "./proxylifecycle-shared.mjs";
export { egressClientEnv } from "./proxylifecycle-egresslog.mjs";
export { haproxyConfig } from "./proxylifecycle-config.mjs";
export { haproxyValidate } from "./proxylifecycle-validate.mjs";
export { reapOrphans } from "./proxylifecycle-docker.mjs";
export { startProxyLifecycle } from "./proxylifecycle-lifecycle.mjs";
export { migrate, rederive } from "./proxylifecycle-migrate.mjs";
export { bootstrap } from "./proxylifecycle-bootstrap.mjs";
export { proxySmoke } from "./proxylifecycle-smoke.mjs";
export { cliSmoke } from "./proxylifecycle-cli.mjs";

import { runProxylifecycleCli } from "./proxylifecycle-cli.mjs";

if (process.argv[1] && (process.argv[1].endsWith("proxylifecycle.mjs") || process.argv[1].endsWith("proxylifecycle"))) {
  runProxylifecycleCli(process.argv.slice(2))
    .then((rc) => {
      if (rc !== 0) process.exitCode = rc;
    })
    .catch((e) => {
      process.stderr.write(`${e.message}\n`);
      process.exitCode = 1;
    });
}
export { loadEgressAllowlist, runEgressProbe } from "./proxylifecycle-egress.mjs";
