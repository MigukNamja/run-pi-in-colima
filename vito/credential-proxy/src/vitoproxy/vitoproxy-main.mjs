import { existsSync } from "node:fs";
import { loadHandoff } from "./vitoproxy-handoff.mjs";
import { createProxy, LOG_FILE } from "./vitoproxy-server.mjs";
import { CA_DIR, HANDOFF_FILE, LOG_DIR } from "./vitoproxy-lifecycle.mjs";
import { createNpmRoute, NPM_PORT } from "./vitoproxy-npm.mjs";
import { PROXY_PORT, VitoProxyError } from "./vitoproxy-shared.mjs";

export async function startServer({ handoffPath = HANDOFF_FILE, caDir = CA_DIR, logDir = LOG_DIR, port = PROXY_PORT, host = "0.0.0.0", upstream, unbound, npm = false, npmPort = NPM_PORT, npmUpstream } = {}) {
  if (!existsSync(handoffPath)) throw new VitoProxyError(`handoff file ${handoffPath} is absent`);
  const grants = loadHandoff({ channel: "tmpfs-0600", path: handoffPath });
  const server = createProxy({ grants, caCert: `${caDir}/ca.crt`, caKey: `${caDir}/ca.key`, logDir, upstream, unbound });
  const listen = (s, p) => new Promise((resolve) => s.listen(p, host, resolve));
  if (npm) {
    const route = createNpmRoute({ caCert: `${caDir}/ca.crt`, caKey: `${caDir}/ca.key`, logDir, logFile: LOG_FILE, upstream: npmUpstream });
    server.on("close", () => route.close());
    server.npmRoute = route;
    await listen(route, npmPort);
  }
  await listen(server, port);
  return server;
}

export async function waitForHandoff(path, { timeoutMs = 30000, stepMs = 100 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (!existsSync(path) && Date.now() < deadline) await new Promise((r) => setTimeout(r, stepMs));
}

export async function main(env = process.env) {
  try {
    await waitForHandoff(HANDOFF_FILE);
    await startServer({ port: Number(env.PROXY_PORT ?? PROXY_PORT), npm: env.VITO_NPM_ROUTE === "1" });
  } catch (e) {
    process.stderr.write(`vitoproxy: refusing to serve: ${e.message}\n`);
    process.exit(1);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { process.stderr.write(`vitoproxy: refusing to serve: ${String(e?.message ?? e)}\n`); process.exit(1); });
