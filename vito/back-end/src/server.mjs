import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createCockpit } from "./cockpit.mjs";
import { notFound, rejectCrossOriginMutation, rejectForeignHost, rejectForeignOrigin, rejectMissingToken, replyJson, failRequest } from "./server-replies.mjs";
import { stewardConfig } from "./server-config.mjs";
import { handleRunRoute } from "./server-api.mjs";
import { handlePromptBox } from "./promptbox.mjs";
import { MANAGER_ROUTE, handleManager, isManagerScoped } from "./managers.mjs";
import { SETTINGS_ROUTE, handleSettings } from "./project-settings.mjs";
import { autoLandRun } from "./land-auto.mjs";
import { handleStart } from "./server-start.mjs";
import { StewardHttpError, Supervisor } from "./supervisor.mjs";
import { listRunRows } from "./runs.mjs";

export { stewardConfig } from "./server-config.mjs";

export function createSteward(options = {}) {
  const config = stewardConfig(options);
  let live = null;
  const supervisor = options.supervisor
    ?? new Supervisor({
      runsDir: config.runsDir,
      spawnOnePath: config.spawnOnePath,
      repoRoot: config.repoRoot,
      onChildExit: (id) => void autoLandRun(live, id).catch(() => {}),
    });
  supervisor.reconcile?.();
  const streams = new Set();
  const ctx = { config, supervisor, streams, startedAt: new Date().toISOString(), token: randomBytes(32).toString("hex"), managerToken: options.managerToken ?? randomBytes(32).toString("hex"), closed: false };
  live = ctx;
  const cockpit = createCockpit({ config, supervisor, streams, startedAt: ctx.startedAt, unmatchedLog: config.unmatchedLog });
  const onRequest = (req, res) => {
    handleRequest(req, res, ctx, cockpit).catch((e) => failRequest(res, e));
  };
  const server = createServer(onRequest);
  const sidecarServer = config.sidecarHost ? createServer(onRequest) : null;
  server.on("upgrade", (req, socket) => cockpit.upgrade(req, socket));
  ctx.server = server;
  const close = async () => {
    if (ctx.closed) return;
    ctx.closed = true;
    for (const cleanup of [...streams]) cleanup();
    cockpit.dispose();
    await supervisor.dispose();
    await closeServers([server, sidecarServer]);
  };
  return {
    server,
    config,
    supervisor,
    token: ctx.token,
    managerToken: ctx.managerToken,
    close,
    listen: () => listenServers(server, sidecarServer, config),
  };
}

async function closeServers(servers) {
  for (const s of servers.filter(Boolean)) {
    const closed = new Promise((resolveClose) => (s.listening ? s.close(resolveClose) : resolveClose()));
    s.closeAllConnections?.();
    await closed;
  }
}

function listenServers(server, sidecarServer, config) {
  return new Promise((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(config.port, config.host, () => {
      const { port } = server.address();
      if (!sidecarServer) return resolveListen({ port, host: config.host });
      sidecarServer.once("error", rejectListen);
      sidecarServer.listen(port, config.sidecarHost, () => resolveListen({ port, host: config.host }));
    });
  });
}

async function handleRequest(req, res, ctx, cockpit) {
  rejectForeignHost(req);
  rejectCrossOriginMutation(req);
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const pathname = url.pathname;
  rejectMissingToken(req, ctx.token, { managerToken: ctx.managerToken, managerScoped: isManagerScoped(pathname) });
  if (pathname === "/api/vito/token") return handleToken(req, res, ctx);
  if (pathname === "/api/v1" || pathname.startsWith("/api/v1/")) {
    return cockpit.request(req, res, url);
  }
  if (pathname.startsWith("/api/vito/")) {
    return apiRequest(req, res, ctx, url);
  }
  return notFound(res, pathname === "/" ? "no page is served here — the Vito cockpit is at http://127.0.0.1:5173/" : `no steward surface at '${pathname}'`);
}

const RUN_ROUTE = /^\/api\/vito\/runs\/([^/]+)(\/cancel|\/events)?$/;

const PROMPTBOX_ROUTE = /^\/api\/vito\/runs\/([^/]+)\/promptbox(\/messages|\/memory)?$/;

async function apiRequest(req, res, ctx, url) {
  const { pathname } = url;
  if (pathname === "/api/vito/health") return handleHealth(req, res, ctx);
  if (pathname === SETTINGS_ROUTE) return handleSettings(req, res, ctx);
  if (pathname === "/api/vito/runs") return handleRuns(req, res, ctx);
  const manager = MANAGER_ROUTE.exec(pathname);
  if (manager) return handleManager(req, res, ctx, decodeURIComponent(manager[1]), manager[2]);
  const box = PROMPTBOX_ROUTE.exec(pathname);
  if (box) return handlePromptBox(req, res, ctx, decodeURIComponent(box[1]), box[2] ?? "");
  const match = RUN_ROUTE.exec(pathname);
  if (!match) return notFound(res, `no steward surface at '${pathname}'`);
  return handleRunRoute(req, res, ctx, url, match);
}

function handleToken(req, res, ctx) {
  if (req.method !== "GET") throw new StewardHttpError(405, "method not allowed on /api/vito/token");
  rejectForeignOrigin(req);
  return replyJson(res, 200, { token: ctx.token });
}

function handleHealth(req, res, ctx) {
  if (req.method !== "GET") throw new StewardHttpError(405, "method not allowed on /api/vito/health");
  return replyJson(res, 200, {
    ok: true,
    runsDir: ctx.config.runsDir,
    steward: { pid: process.pid, since: ctx.startedAt },
    activeRunId: ctx.supervisor.activeRunId,
  });
}

function handleRuns(req, res, ctx) {
  const method = req.method ?? "GET";
  if (method === "GET") return replyJson(res, 200, listRunRows(ctx.config.runsDir, { controllableId: ctx.supervisor.activeRunIds ?? ctx.supervisor.activeRunId }));
  if (method === "POST") return handleStart(req, res, ctx);
  throw new StewardHttpError(405, "method not allowed on /api/vito/runs");
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (invokedDirectly) {
  const steward = createSteward();
  const bound = await steward.listen();
  process.stdout.write(`vito steward: http://${steward.config.host}:${bound.port}/ — api /api/vito + /api/v1 — runs ${steward.config.runsDir}\n`);
  let stopping = false;
  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    void steward.close().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
