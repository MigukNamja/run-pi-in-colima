import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { loadHandoff } from "./vitoproxy-handoff.mjs";
import { createProxy, LOG_FILE } from "./vitoproxy-server.mjs";
import { CA_DIR, HANDOFF_FILE, LOG_DIR } from "./vitoproxy-lifecycle.mjs";
import { createNpmRoute, NPM_PORT } from "./vitoproxy-npm.mjs";
import { createEmbedRoute, EMBED_PORT, parseEmbedTarget } from "./vitoproxy-embed.mjs";
import { createSystemOneRoute, SYSTEMONE_PORT, parseSystemOneTarget } from "./vitoproxy-systemone.mjs";
import { createSplashRoute, SPLASH_PORT, parseSplashTarget } from "./vitoproxy-splash.mjs";
import { createSearchRoute, SEARCH_PORT, parseSearchTarget } from "./vitoproxy-searchroute.mjs";
import { normalizeGrantHost } from "./vitoproxy-policy.mjs";
import { PROXY_PORT, VitoProxyError } from "./vitoproxy-shared.mjs";

function buildSplashRoute({ splash, grants, logDir, upstream, track }) {
  assert(Array.isArray(grants), `buildSplashRoute checks the ${typeof grants} grants handed by the handoff, and a missing list would make the route's credential binding unknowable`);
  assert(typeof logDir === "string", `buildSplashRoute logs through ${typeof logDir}, and the route needs the access-log directory startServer was given`);
  assert(typeof track === "function", `buildSplashRoute tracks through ${typeof track}, and an untracked route would outlive the proxy server`);
  const target = parseSplashTarget(splash);
  if (splash && !target) throw new VitoProxyError(`splash route target '${splash}' is not host:port`);
  if (!target) return null;
  const hostName = normalizeGrantHost(target.host);
  const grant = grants.find((g) => g.name === "SPLASH_API_KEY" && g.hosts.includes(hostName));
  if (!grant) throw new VitoProxyError(`splash route target '${splash}' has no SPLASH_API_KEY grant bound to ${hostName}`);
  return track(createSplashRoute({ target, grant, logDir, logFile: LOG_FILE, upstream }));
}

function buildSearchRoute({ search, logDir, upstream, track }) {
  assert(typeof logDir === "string", `buildSearchRoute logs through ${typeof logDir}, and the route needs the access-log directory startServer was given`);
  assert(typeof track === "function", `buildSearchRoute tracks through ${typeof track}, and an untracked route would outlive the proxy server`);
  const target = parseSearchTarget(search);
  if (search && !target) throw new VitoProxyError(`search route target '${search}' is not host:port`);
  return target ? track(createSearchRoute({ target, logDir, logFile: LOG_FILE, upstream })) : null;
}

function buildRoutes({ npm, caDir, logDir, npmUpstream, embed, embedUpstream, systemOne, systemOneUpstream, splash, grants, splashUpstream, search, searchUpstream, track }) {
  assert(typeof caDir === "string", `buildRoutes reads the run CA from ${typeof caDir}, and the npm route needs the certificate and key startServer was given`);
  assert(typeof logDir === "string", `buildRoutes logs through ${typeof logDir}, and every route needs the access-log directory startServer was given`);
  assert(typeof track === "function", `buildRoutes tracks through ${typeof track}, and an untracked route would outlive the proxy server`);
  const routes = {};
  if (npm) routes.npmRoute = track(createNpmRoute({ caCert: `${caDir}/ca.crt`, caKey: `${caDir}/ca.key`, logDir, logFile: LOG_FILE, upstream: npmUpstream }));
  const target = parseEmbedTarget(embed);
  if (embed && !target) throw new VitoProxyError(`embed route target '${embed}' is not host:port`);
  if (target) routes.embedRoute = track(createEmbedRoute({ target, logDir, logFile: LOG_FILE, upstream: embedUpstream }));
  const judgeTarget = parseSystemOneTarget(systemOne);
  if (systemOne && !judgeTarget) throw new VitoProxyError(`systemone route target '${systemOne}' is not host:port`);
  if (judgeTarget) routes.systemOneRoute = track(createSystemOneRoute({ target: judgeTarget, logDir, logFile: LOG_FILE, upstream: systemOneUpstream }));
  routes.splashRoute = buildSplashRoute({ splash, grants, logDir, upstream: splashUpstream, track });
  routes.searchRoute = buildSearchRoute({ search, logDir, upstream: searchUpstream, track });
  return routes;
}

export async function startServer({ handoffPath = HANDOFF_FILE, caDir = CA_DIR, logDir = LOG_DIR, port = PROXY_PORT, host = "0.0.0.0", upstream, unbound, npm = false, npmPort = NPM_PORT, npmUpstream, embed = null, embedPort = EMBED_PORT, embedUpstream, systemOne = null, systemOnePort = SYSTEMONE_PORT, systemOneUpstream, splash = null, splashPort = SPLASH_PORT, splashUpstream, search = null, searchPort = SEARCH_PORT, searchUpstream } = {}) {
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
  Object.assign(server, buildRoutes({ npm, caDir, logDir, npmUpstream, embed, embedUpstream, systemOne, systemOneUpstream, splash, grants, splashUpstream, search, searchUpstream, track }));
  if (server.npmRoute) await listen(server.npmRoute, npmPort);
  if (server.embedRoute) await listen(server.embedRoute, embedPort);
  if (server.systemOneRoute) await listen(server.systemOneRoute, systemOnePort);
  if (server.splashRoute) await listen(server.splashRoute, splashPort);
  if (server.searchRoute) await listen(server.searchRoute, searchPort);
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
    await startServer({ port: Number(env.PROXY_PORT ?? PROXY_PORT), npm: env.VITO_NPM_ROUTE === "1", embed: env.VITO_EMBED_ROUTE || null, systemOne: env.VITO_SYSTEMONE_ROUTE || null, splash: env.VITO_SPLASH_ROUTE || null, search: env.VITO_SEARXNG_ROUTE || null });
  } catch (e) {
    assert(e instanceof Error, `main refuses on ${typeof e}, and everything that stops the serve is an error carrying a message to show`);
    process.stderr.write(`vitoproxy: refusing to serve: ${e.message}\n`);
    process.exit(1);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { process.stderr.write(`vitoproxy: refusing to serve: ${String(e?.message ?? e)}\n`); process.exit(1); });
