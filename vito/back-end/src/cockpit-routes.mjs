import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadFixtureTable } from "./cockpit-corpus.mjs";
import { answerModels, liveConfig, liveHealth, liveProviderStatus } from "./cockpit-live.mjs";
import { answerRunRead, answerRunsIndex, answerRunsList } from "./cockpit-project.mjs";
import { logUnmatched, replyJson, serveFixtureBytes, serveIdleSse } from "./cockpit-http.mjs";
import { answerRunsPost } from "./cockpit-runs-post.mjs";
import { removeStaging } from "./cockpit-attachstage.mjs";
import { cockpitUpgrade } from "./cockpit-ws.mjs";
import { answerManagerRoute, isManagerKind, MANAGER_ROUTES } from "./cockpit-managers.mjs";
import { createWorkspaceBus } from "./cockpit-workspace-events.mjs";

const API_PREFIX = "/api/v1";

const RUNS_POST_PATTERN = /^\/(?:p\/[^/]+\/)?runs$/;
const RUNS_LIST_PATTERN = /^\/(?:p\/[^/]+\/)?runs$/;
const RUN_READ_PATTERN = /^\/(?:p\/[^/]+\/)?runs\/([^/]+)$/;
const TELEMETRY_POST_PATTERN = /^\/telemetry\/(?:page|event|error)$/;
const SSE_PATTERN = /^\/(?:p\/[^/]+\/)?(?:workspace\/)?(?:events|webhooks\/events)$/;

function apiSubpath(pathname) {
  return pathname.startsWith(API_PREFIX) ? pathname.slice(API_PREFIX.length) : pathname;
}

const LIVE_ROUTE_HEAD = [
  { method: "GET", kind: "runs-list", match: (path) => (RUNS_LIST_PATTERN.test(path) ? { yieldWhenEmpty: true } : null) },
  ...MANAGER_ROUTES,
  { method: "GET", kind: "live-health", match: (path) => (path === "/health" || path === "/workspace/health" ? {} : null) },
  { method: "GET", kind: "live-config", match: (path) => (path === "/config" ? {} : null) },
  { method: "GET", kind: "live-providers", match: (path) => (path === "/providers/status" ? {} : null) },
  { method: "GET", kind: "live-models", match: (path) => (path === "/models" ? {} : null) },
  { method: "GET", kind: "run-read", match: (path) => {
      const m = RUN_READ_PATTERN.exec(path);
      return m ? { id: decodeURIComponent(m[1]) } : null;
    } },
];

const LIVE_ROUTE_TAIL = [
  { method: "GET", kind: "runs-list", match: (path) => (RUNS_LIST_PATTERN.test(path) ? {} : null) },
  { method: "GET", kind: "runs-index", match: (path) => (path === "/workspace/runs-index" ? {} : null) },
  { method: "POST", kind: "runs-create", match: (path) => (RUNS_POST_PATTERN.test(path) ? {} : null) },
  { method: "POST", kind: "telemetry-drop", match: (path) => (TELEMETRY_POST_PATTERN.test(path) ? {} : null) },
  { method: "GET", kind: "sse", match: (path) => (SSE_PATTERN.test(path) ? {} : null) },
];

function buildRouteTable(fixtureRows) {
  return [
    ...LIVE_ROUTE_HEAD,
    ...fixtureRows.map((row) => ({ method: "GET", kind: "fixture", row, match: (path) => (path === row.path ? {} : null) })),
    ...LIVE_ROUTE_TAIL,
  ];
}

export function createCockpit(options = {}) {
  const config = options.config;
  const supervisor = options.supervisor;
  const fixturesDir = options.fixturesDir ?? config.fixturesDir;
  const fixtureTable = loadFixtureTable(fixturesDir, options.allowlist);

  const startedAtMs = options.startedAtMs ?? Date.now();
  const startedAt = options.startedAt ?? new Date(startedAtMs).toISOString();
  let version = "unknown";
  try {
    version = JSON.parse(readFileSync(join(config.repoRoot, "package.json"), "utf8")).version ?? "unknown";
  } catch {}
  let gitVersion = null;
  try {
    const probe = spawnSync("git", ["--version"], { encoding: "utf8" });
    if (probe.status === 0) gitVersion = probe.stdout.trim();
  } catch {}

  const fixtureRows = [...fixtureTable.entries()].map(([key, row]) => ({ path: key.slice("GET ".length), ...row }));
  const routes = buildRouteTable(fixtureRows);
  const streams = options.streams ?? new Set();

  const ctx = {
    config,
    supervisor,
    fixturesDir,
    routes,
    fixtureTable,
    streams,
    startedAt,
    startedAtMs,
    version,
    gitVersion,
    runtimeId: randomUUID(),
    unmatchedLog: options.unmatchedLog ?? null,
    workspaceBus: createWorkspaceBus(config.runsDir),
    managerTurn: options.managerTurn,
    attachmentStaging: null,
  };

  return {
    request: (req, res, url) => cockpitRequest(req, res, url, ctx),
    upgrade: (req, socket) => cockpitUpgrade(req, socket, ctx),
    table: fixtureTable,
    dispose: () => {
      ctx.workspaceBus.dispose();
      removeStaging(ctx.attachmentStaging);
      ctx.attachmentStaging = null;
    },
  };
}

const ANSWERS = {
  "live-health": (req, res, url, ctx) => replyJson(res, 200, liveHealth(ctx)),
  "live-config": (req, res) => replyJson(res, 200, liveConfig()),
  "live-providers": (req, res, url, ctx) => replyJson(res, 200, liveProviderStatus(ctx)),
  "live-models": (req, res, url, ctx) => answerModels(res, url, ctx),
  "runs-list": (req, res, url, ctx, hit) => answerRunsList(res, ctx.config.runsDir, hit),
  "runs-index": (req, res, url, ctx) => answerRunsIndex(res, ctx.config.runsDir),
  "run-read": (req, res, url, ctx, hit) => answerRunRead(res, hit.id, ctx.config.runsDir),
  fixture: (req, res, url, ctx, hit, route) => serveFixtureBytes(res, route.row),
  "runs-create": (req, res, url, ctx) => answerRunsPost(req, res, ctx),
  "telemetry-drop": (req, res) => res.writeHead(204).end(),
  sse: (req, res, url, ctx) => serveIdleSse(res, ctx.streams),
};

export function routeReply(req, res, url, ctx, route, hit) {
  if (isManagerKind(route.kind)) return answerManagerRoute(req, res, ctx, route.kind, hit, url);
  const answer = ANSWERS[route.kind];
  return answer ? answer(req, res, url, ctx, hit, route) : null;
}

async function cockpitRequest(req, res, url, ctx) {
  const original = url.pathname;
  const path = apiSubpath(original);
  const method = req.method ?? "GET";

  for (const route of ctx.routes) {
    if (route.method !== method) continue;
    const hit = route.match(path);
    if (!hit) continue;
    const reply = routeReply(req, res, url, ctx, route, hit);
    if (reply !== null) return reply;
  }

  const line = `${method} ${original}`;
  logUnmatched(ctx, line);
  if (method === "GET") return replyJson(res, 404, { error: `no cockpit route: GET ${original}` });
  return replyJson(res, 501, { error: `not implemented: ${method} ${original}` });
}
