import { ProxyConfigError, startProxyLifecycle } from "../../../.sandcastle/proxylifecycle/proxylifecycle.mjs";
import { FORWARDABLE_NAMES, loadForwards, planEnv } from "../../../.sandcastle/forwards.mjs";

export { ProxyConfigError };
export const FORWARD_NAMES = FORWARDABLE_NAMES;

export async function startCredProxy(opts = {}) {
  const forwards = opts.forwards ?? loadForwards({ storeDir: opts.storeDir });
  const plan = planEnv({ declared: opts.declared ?? Object.keys(forwards), forwards });
  const lifecycle = await startProxyLifecycle({
    storeDir: opts.storeDir,
    docker: opts.docker,
    noSignalHandlers: opts.noSignalHandlers,
    ...(opts.internalNetwork ? { internalNetwork: true } : {}),
    ...(opts.gateway ? { gateway: opts.gateway } : {}),
  });
  return {
    runId: lifecycle.runId,
    network: lifecycle.network,
    container: lifecycle.container,
    env: plan.forwarded,
    teardown: lifecycle.teardown,
  };
}

export function proxySummaryOf(handle) {
  if (!handle) return null;
  return { runId: handle.runId, network: handle.network, container: handle.container };
}
