import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { loadHandoff } from "./vitoproxy-handoff.mjs";
import { createProxy, LOG_FILE } from "./vitoproxy-server.mjs";
import { CA_DIR, HANDOFF_FILE, LOG_DIR } from "./vitoproxy-lifecycle.mjs";
import { createNpmRoute, NPM_PORT } from "./vitoproxy-npm.mjs";
import { createEmbedRoute, EMBED_PORT, parseEmbedTarget } from "./vitoproxy-embed.mjs";
import { createSystemOneRoute, SYSTEMONE_PORT, parseSystemOneTarget } from "./vitoproxy-systemone.mjs";
import { PROXY_PORT, VitoProxyError } from "./vitoproxy-shared.mjs";

export async function startServer({ handoffPath = HANDOFF_FILE, caDir = CA_DIR, logDir = LOG_DIR, port = PROXY_PORT, host = "0.0.0.0", upstream, unbound, npm = false, npmPort = NPM_PORT, npmUpstream, embed = null, embedPort = EMBED_PORT, embedUpstream, systemOne = null, systemOnePort = SYSTEMONE_PORT, systemOneUpstream } = {}) {
  assert(typeof logDir === "string", `startServer logs to ${typeof logDir}, and the access log directory the server writes must be a path`);
  assert(Number.isInteger(port), `startServer listens on port ${port}, and the port comes from the environment or the default`);
  if (!existsSync(handoffPath)) throw new VitoProxyError(`handoff file ${handoffPath} is absent`);
  const grants = loadHandoff({ channel: "tmpfs-0600", path: handoffPath });
  const server = createProxy({ grants, caCert: `${caDir}/ca.crt`, caKey: `${caDir}/ca.key`, logDir, upstream, unbound });
  const listen = (s, p) => {
    assert(typeof s.listen === "function", `listen starts ${typeof s}, and startServer listens the proxy and each route it built`);
    assert(Number.isInteger(p), `listen starts on port ${p}, and every port it is given comes from the environment or a default`);
    return new Promise((resolve) => s.listen(p, host, resolve));
  };
  const track = (route) => {
    assert(typeof route.close === "function", `track closes ${typeof route} with the server, and every route it tracks is an HTTP server it can close`);
    assert(typeof route.listen === "function", `track listens ${typeof route}, and a route startServer tracks must be one it can listen on`);
    server.on("close", () => route.close());
    return route;
  };
  if (npm) {
    const route = createNpmRoute({ caCert: `${caDir}/ca.crt`, caKey: `${caDir}/ca.key`, logDir, logFile: LOG_FILE, upstream: npmUpstream });
    track(route);
    server.npmRoute = route;
    await listen(route, npmPort);
  }
  const target = parseEmbedTarget(embed);
  if (embed && !target) throw new VitoProxyError(`embed route target '${embed}' is not host:port`);
  if (target) {
    const route = track(createEmbedRoute({ target, logDir, logFile: LOG_FILE, upstream: embedUpstream }));
    server.embedRoute = route;
    await listen(route, embedPort);
  }
  const judgeTarget = parseSystemOneTarget(systemOne);
  if (systemOne && !judgeTarget) throw new VitoProxyError(`systemone route target '${systemOne}' is not host:port`);
  if (judgeTarget) {
    const route = track(createSystemOneRoute({ target: judgeTarget, logDir, logFile: LOG_FILE, upstream: systemOneUpstream }));
    server.systemOneRoute = route;
    await listen(route, systemOnePort);
  }
  await listen(server, port);
  return server;
}

export async function waitForHandoff(path, { timeoutMs = 30000, stepMs = 100, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  assert(typeof path === "string", `waitForHandoff waits on ${typeof path}, and startServer's launcher hands it the handoff path`);
  assert(stepMs > 0, `waitForHandoff polls every ${stepMs}ms, and a non-positive step would spin the event loop forever`);
  assert(typeof now === "function", `waitForHandoff reads the clock through ${typeof now}, and the caller hands it a function returning epoch milliseconds`);
  assert(typeof sleep === "function", `waitForHandoff holds a poll through ${typeof sleep}, and the caller hands it a function that settles after the step`);
  const deadline = now() + timeoutMs;
  while (!existsSync(path) && now() < deadline) await sleep(stepMs);
}

export async function main(env = process.env) {
  assert(typeof env === "object", `main reads ${typeof env}, and callers hand it the process env or a test env`);
  try {
    await waitForHandoff(HANDOFF_FILE);
    await startServer({ port: Number(env.PROXY_PORT ?? PROXY_PORT), npm: env.VITO_NPM_ROUTE === "1", embed: env.VITO_EMBED_ROUTE || null, systemOne: env.VITO_SYSTEMONE_ROUTE || null });
  } catch (e) {
    assert(e instanceof Error, `main refuses on ${typeof e}, and everything that stops the serve is an error carrying a message to show`);
    process.stderr.write(`vitoproxy: refusing to serve: ${e.message}\n`);
    process.exit(1);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { process.stderr.write(`vitoproxy: refusing to serve: ${String(e?.message ?? e)}\n`); process.exit(1); });
