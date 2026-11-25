import { generateRunCa, removeRunCa } from "./vitoproxy-ca.mjs";
import { startProxy, stopProxy, sandboxEnv, sandboxNetwork, CA_DIR } from "./vitoproxy-lifecycle.mjs";

const SIGNALS = ["SIGINT", "SIGTERM"];

export async function withProxyCa(options, fn) {
  const { proc = process, baseDir, forbiddenRoots, openssl, days, ...proxyOptions } = options;
  const ca = generateRunCa({ runId: options.runId, grants: options.grants, baseDir, forbiddenRoots, openssl, days });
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
    const handle = startProxy({ ...proxyOptions, caDir: ca.proxyDir });
    return await fn({
      ...handle,
      network: sandboxNetwork(options.runId),
      env: sandboxEnv(),
      sandboxMount: `${ca.sandboxDir}:${CA_DIR}:ro`,
      sandboxCaDir: ca.sandboxDir,
      ca,
    });
  } finally {
    detach();
    cleanup();
  }
}
