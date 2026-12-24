import assert from "node:assert/strict";
import { homedir } from "node:os";
import { generateRunCa, removeRunCa } from "./vitoproxy-ca.mjs";
import { wantsNpmRoute } from "./vitoproxy-npm.mjs";
import { NETWORK_ALIAS } from "./vitoproxy-shared.mjs";
import { homeForbidden } from "./vitoproxy-sandbox.mjs";
import { startProxy, stopProxy, reapStale, sandboxEnv, sandboxNetwork, CA_DIR } from "./vitoproxy-lifecycle.mjs";
import { armSignalPolicy } from "../../../../afk-run/src/signalpolicy.mjs";

export const RUN_SIGNAL_POLICY = Object.freeze({
  signals: Object.freeze(["SIGINT", "SIGTERM", "SIGHUP"]),
  once: true,
  disarm: true,
  deferred: false,
  reraise: "always",
  exitCodes: Object.freeze({}),
});

export async function withProxyCa(options, fn) {
  assert(typeof fn === "function", `withProxyCa runs ${typeof fn} inside the CA and proxy's life, and callers hand it the probe or run that works under them`);
  assert(Array.isArray(options.grants), `withProxyCa mints the CA for ${typeof options.grants}, and callers hand it the grants this run injects`);
  const { proc = process, baseDir, forbiddenRoots = homeForbidden(homedir()), openssl, days, ...proxyOptions } = options;
  const npm = wantsNpmRoute(options.grants);
  const ca = generateRunCa({ runId: options.runId, grants: options.grants, baseDir, forbiddenRoots, openssl, days, extraHosts: npm ? [NETWORK_ALIAS] : [] });
  let cleaned = false;
  const cleanup = () => {
    assert(typeof options.runId === "string", `cleanup stops the run named ${typeof options.runId}, and stopProxy builds the container's name from it`);
    assert(typeof ca.root === "string", `cleanup removes the CA from ${typeof ca.root}, and a CA without a directory would leave its key and cert on disk`);
    if (cleaned) return;
    cleaned = true;
    stopProxy(options);
    removeRunCa(ca);
  };
  const detach = armSignalPolicy({ ...RUN_SIGNAL_POLICY, steps: [cleanup], target: proc });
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
