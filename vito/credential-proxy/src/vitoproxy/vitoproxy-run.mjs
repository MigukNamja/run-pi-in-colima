import { generateRunCa, removeRunCa } from "./vitoproxy-ca.mjs";
import { wantsNpmRoute } from "./vitoproxy-npm.mjs";
import { NETWORK_ALIAS } from "./vitoproxy-shared.mjs";
import { startProxy, stopProxy, reapStale, sandboxEnv, sandboxNetwork, CA_DIR } from "./vitoproxy-lifecycle.mjs";

const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"];

export async function withProxyCa(options, fn) {
  const { proc = process, baseDir, forbiddenRoots, openssl, days, ...proxyOptions } = options;
  const npm = wantsNpmRoute(options.grants);
  const ca = generateRunCa({ runId: options.runId, grants: options.grants, baseDir, forbiddenRoots, openssl, days, extraHosts: npm ? [NETWORK_ALIAS] : [] });
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    stopProxy(options);
    removeRunCa(ca);
  };
  const handlers = SIGNALS.map((sig) => [sig, () => { cleanup(); detach(); proc.kill(proc.pid, sig); }]);
  const detach = () => handlers.forEach(([sig, h]) => proc.removeListener(sig, h));
  handlers.forEach(([sig, h]) => proc.on(sig, h));
  try {
    reapStale({ docker: options.docker });
    const handle = startProxy({ ...proxyOptions, caDir: ca.proxyDir, npm });
    return await fn({
      ...handle,
      network: sandboxNetwork(options.runId),
      env: { ...sandboxEnv(), ...(handle.npmRoute?.env ?? {}) },
      sandboxMount: `${ca.sandboxDir}:${CA_DIR}:ro`,
      sandboxCaDir: ca.sandboxDir,
      ca,
    });
  } finally {
    detach();
    cleanup();
  }
}
