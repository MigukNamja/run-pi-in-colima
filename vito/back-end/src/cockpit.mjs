import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { spawnSync } from "node:child_process";
import { readRunRecordOr, RunRecordError, titleOf, validRunId } from "./runs.mjs";
import { DEFAULT_MODEL } from "../../orchestrator/src/default-model.mjs";
import { isDiscoveryRunner, piModelCatalog, unavailableCatalog } from "./models.mjs";

const API_PREFIX = "/api/v1";

const RUNS_POST_PATTERN = /^\/(?:p\/[^/]+\/)?runs$/;
const RUN_READ_PATTERN = /^\/(?:p\/[^/]+\/)?runs\/([^/]+)$/;
const TELEMETRY_POST_PATTERN = /^\/telemetry\/(?:page|event|error)$/;
const SSE_PATTERN = /^\/(?:p\/[^/]+\/)?(?:workspace\/)?(?:events|webhooks\/events)$/;
const WS_PATH = `${API_PREFIX}/ws`;

export const COCKPIT_FIXTURE_ALLOWLIST = [
  "GET_v1_projects.json",
  "GET_v1_repo.json",
  "GET_v1_ui-state.json",
  "GET_v1_workspace_ui-state.json",
  "GET_v1_workspace_config.json",
  "GET_v1_skills.json",
  "GET_v1_workflows.json",
  "GET_v1_workflows_nodes.json",
  "GET_v1_workspace_agent-profiles.json",
  "GET_v1_workspace_agent-profiles_fallback-policy.json",
  "GET_v1_launch-key.json",
  "GET_v1_p_workspace_runs.json",
  "GET_v1_workspace_self-update.json",
  "GET_v1_telemetry_consent.json",
  "GET_v1_p_workspace_webhooks_disabled.json",
  "GET_v1_open-targets.json",
  "GET_v1_github_limit_50.json",
  "GET_v1_star-count.json",
  "GET_v1_automations.json",
  "GET_v1_workspace_skills-update.json",
  "GET_v1_workspace_skills-update_projectId_workspace.json",
];

export class CockpitCorpusError extends Error {}

export function loadFixtureTable(fixturesDir, allowlist = COCKPIT_FIXTURE_ALLOWLIST) {
  const indexPath = join(fixturesDir, "index.json");
  let index;
  try {
    index = JSON.parse(readFileSync(indexPath, "utf8"));
  } catch (e) {
    throw new CockpitCorpusError(`the cockpit fixture corpus is unreadable at ${indexPath}: ${e?.message ?? e}`);
  }
  if (!Array.isArray(index.fixtures)) {
    throw new CockpitCorpusError(`${indexPath} carries no fixtures[] array`);
  }
  const byFile = new Map();
  for (const entry of index.fixtures) {
    if (entry && typeof entry.file === "string" && entry.method === "GET" && typeof entry.path === "string") {
      const name = entry.file.replace(/^api\//, "");
      if (!byFile.has(name)) byFile.set(name, entry);
    }
  }
  const table = new Map();
  for (const file of allowlist) {
    const entry = byFile.get(file);
    if (!entry) {
      throw new CockpitCorpusError(`allowlisted fixture '${file}' is not a GET row in ${indexPath} — the allowlist and the corpus disagree`);
    }
    const abs = normalize(join(fixturesDir, entry.file));
    if (!abs.startsWith(normalize(fixturesDir)) || !existsSync(abs)) {
      throw new CockpitCorpusError(`${indexPath} names '${entry.file}' but the file is missing under ${fixturesDir}`);
    }
    table.set(`GET ${entry.path}`, { status: entry.status ?? 200, file: entry.file, abs });
  }
  return table;
}

function apiSubpath(pathname) {
  return pathname.startsWith(API_PREFIX) ? pathname.slice(API_PREFIX.length) : pathname;
}

function repoFacts(repoRoot) {
  let branch = null;
  let remote = null;
  try {
    const head = readFileSync(join(repoRoot, ".git", "HEAD"), "utf8").trim();
    const ref = /^ref: (.+)$/.exec(head);
    branch = ref ? ref[1].replace(/^refs\/heads\//, "") : head.slice(0, 12);
  } catch {}
  try {
    const config = readFileSync(join(repoRoot, ".git", "config"), "utf8");
    const origin = config.indexOf('[remote "origin"]');
    if (origin >= 0) {
      const url = /^\s*url\s*=\s*(\S+)\s*$/m.exec(config.slice(origin));
      remote = url ? url[1] : null;
    }
  } catch {}
  return { branch, remote };
}

function liveHealth(ctx) {
  const repo = repoFacts(ctx.config.repoRoot);
  const modelsJson = ctx.config.modelsStorePath;
  const modelsReady = existsSync(modelsJson);
  return {
    version: ctx.version,
    runtimeId: ctx.runtimeId,
    repoRoot: ctx.config.repoRoot,
    repo: { root: ctx.config.repoRoot, branch: repo.branch, remote: repo.remote },
    checks: [
      modelsReady
        ? { name: "pi", available: true, version: "vito orchestrator (spawn-one)" }
        : { name: "pi", available: false, hint: `run bin/init-repo.sh to provision ${modelsJson}` },
      ctx.gitVersion !== null
        ? { name: "git", available: true, version: ctx.gitVersion }
        : { name: "git", available: false, hint: "git is not on the steward's PATH" },
    ],
    defaultRunner: "pi",
    forge: repo.remote ? { kind: "github", available: true } : null,
    capabilities: {
      localHandoff: false,
      terminal: false,
      designMode: false,
      followups: false,
      singleProject: true,
      automations: false,
      webhooks: false,
      dispatch: false,
      tokenMetrics: false,
      tokenUsageMetrics: false,
      costMetrics: false,
    },
    projects: [{ id: "default", name: "default" }],
    bootProject: "default",
    steward: { pid: process.pid, since: ctx.startedAt, uptimeSeconds: Math.round((Date.now() - ctx.startedAtMs) / 1000) },
    activeRunId: ctx.supervisor.activeRunId ?? null,
  };
}

function liveProviderStatus(ctx) {
  const ready = ctx.supervisor.startReadiness();
  return {
    providers: [
      ready.ok
        ? { provider: "pi", status: "connected", enabled: true }
        : { provider: "pi", status: "disconnected", enabled: true, hint: ready.reason },
    ],
  };
}

function liveConfig() {
  return {
    baseBranch: "main",
    defaultRunner: "pi",
    systemPrompt: null,
    branchNaming: null,
    defaultModels: { pi: DEFAULT_MODEL },
    modelsLocked: false,
    maxParallel: 1,
    memoryLimitMb: null,
    worktreeRetention: 0,
    liveTitleUpdates: null,
    reviewGate: null,
    profile: null,
    taskWorkspace: "worktree",
    landing: null,
    landingBlocked: null,
    requiredChecks: [],
    defaultSkill: null,
    askSkill: null,
    teamSkills: false,
  };
}

function answerModels(res, url, ctx) {
  const runner = url.searchParams.get("runner") ?? "";
  if (!isDiscoveryRunner(runner)) {
    return replyJson(res, 400, { error: `runner '${runner}' has no host model discovery` });
  }
  if (runner !== "pi") {
    return replyJson(res, 200, unavailableCatalog(runner, `${runner} has no host installation on this machine`));
  }
  return replyJson(res, 200, piModelCatalog(ctx.config.modelsStorePath));
}

function runRefusal(taskGiven) {
  return taskGiven
    ? { error: "starting runs from the cockpit is not wired yet (#6) — the run was not created" }
    : { error: 'task is required (POST JSON {"task": "…"})' };
}

function projectRun(record) {
  const body = {
    id: record.id,
    title: titleOf(record.task),
    task: record.task,
    workflow: "direct",
    runner: "pi",
    status: record.status,
    createdAt: record.createdAt,
    startedAt: record.startedAt,
    finishedAt: record.closedAt,
    tokensUsed: 0,
    archived: false,
    branch: record.branch,
    steps: [],
  };
  if (record.worktree?.name) body.worktreePath = record.worktree.name;
  if (record.status === "failed" && record.exitReason) body.error = record.exitReason;
  return body;
}

function answerRunRead(res, id, runsDir) {
  if (!validRunId(id)) return replyJson(res, 404, { error: "not found" });
  let record;
  try {
    record = readRunRecordOr(runsDir, id);
  } catch (e) {
    return replyJson(res, 500, { error: e instanceof RunRecordError ? e.message : String(e) });
  }
  if (!record) return replyJson(res, 404, { error: "not found" });
  return replyJson(res, 200, projectRun(record));
}

function readTaskBody(req) {
  return new Promise((resolvePromise) => {
    const chunks = [];
    let settled = false;
    req.on("data", (chunk) => {
      if (!settled) chunks.push(chunk);
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString("utf8");
      if (raw === "") return resolvePromise(null);
      try {
        resolvePromise(JSON.parse(raw));
    } catch {
        resolvePromise(undefined);
      }
    });
    req.on("error", () => {
      if (settled) return;
      settled = true;
      resolvePromise(undefined);
    });
  });
}

function replyJson(res, status, body) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

function serveFixtureBytes(res, row) {
  let body;
  try {
    body = readFileSync(row.abs);
  } catch (e) {
    replyJson(res, 500, { error: `cockpit: index names ${row.file} but it is unreadable: ${e?.message ?? e}` });
    return;
  }
  res.writeHead(row.status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(body);
}

function serveIdleSse(res, streams) {
  res.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-store",
    connection: "keep-alive",
  });
  res.write(": steward event stream — no events are produced\n\n");
  const keepAlive = setInterval(() => {
    try {
      res.write(": keep-alive\n\n");
    } catch {}
  }, 25_000);
  const cleanup = () => {
    clearInterval(keepAlive);
    streams.delete(cleanup);
    try {
      res.end();
    } catch {}
  };
  streams.add(cleanup);
  res.on("close", cleanup);
}

function logUnmatched(ctx, line) {
  if (!ctx.unmatchedLog) return;
  try {
    mkdirSync(dirname(ctx.unmatchedLog), { recursive: true });
    appendFileSync(ctx.unmatchedLog, `${new Date().toISOString()} ${line}\n`);
  } catch {}
}

async function answerRunsPost(req, res) {
  const body = await readTaskBody(req);
  const taskGiven = body !== null && body !== undefined && typeof body === "object" && typeof body.task === "string" && body.task.trim() !== "";
  return replyJson(res, 400, runRefusal(taskGiven));
}

function buildRouteTable(fixtureRows) {
  return [
    { method: "GET", kind: "live-health", match: (path) => (path === "/health" || path === "/workspace/health" ? {} : null) },
    { method: "GET", kind: "live-config", match: (path) => (path === "/config" ? {} : null) },
    { method: "GET", kind: "live-providers", match: (path) => (path === "/providers/status" ? {} : null) },
    { method: "GET", kind: "live-models", match: (path) => (path === "/models" ? {} : null) },
    { method: "GET", kind: "run-read", match: (path) => {
        const m = RUN_READ_PATTERN.exec(path);
        return m ? { id: decodeURIComponent(m[1]) } : null;
      } },
    ...fixtureRows.map((row) => ({ method: "GET", kind: "fixture", row, match: (path) => (path === row.path ? {} : null) })),
    { method: "POST", kind: "runs-refusal", match: (path) => (RUNS_POST_PATTERN.test(path) ? {} : null) },
    { method: "POST", kind: "telemetry-drop", match: (path) => (TELEMETRY_POST_PATTERN.test(path) ? {} : null) },
    { method: "GET", kind: "sse", match: (path) => (SSE_PATTERN.test(path) ? {} : null) },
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
  };

  return {
    request: (req, res, url) => cockpitRequest(req, res, url, ctx),
    upgrade: (req, socket) => cockpitUpgrade(req, socket),
    table: fixtureTable,
  };
}

async function cockpitRequest(req, res, url, ctx) {
  const original = url.pathname;
  const path = apiSubpath(original);
  const method = req.method ?? "GET";

  for (const route of ctx.routes) {
    if (route.method !== method) continue;
    const hit = route.match(path);
    if (!hit) continue;
    if (route.kind === "live-health") return replyJson(res, 200, liveHealth(ctx));
    if (route.kind === "live-config") return replyJson(res, 200, liveConfig());
    if (route.kind === "live-providers") return replyJson(res, 200, liveProviderStatus(ctx));
    if (route.kind === "live-models") return answerModels(res, url, ctx);
    if (route.kind === "run-read") return answerRunRead(res, hit.id, ctx.config.runsDir);
    if (route.kind === "fixture") return serveFixtureBytes(res, route.row);
    if (route.kind === "runs-refusal") return answerRunsPost(req, res);
    if (route.kind === "telemetry-drop") return res.writeHead(204).end();
    if (route.kind === "sse") return serveIdleSse(res, ctx.streams);
  }

  const line = `${method} ${original}`;
  logUnmatched(ctx, line);
  if (method === "GET") return replyJson(res, 404, { error: `no cockpit route: GET ${original}` });
  return replyJson(res, 501, { error: `not implemented: ${method} ${original}` });
}

function cockpitUpgrade(req, socket) {
  const { pathname } = new URL(req.url ?? "/", "http://127.0.0.1");
  if (pathname !== WS_PATH) {
    socket.destroy();
    return;
  }
  const host = String(req.headers.host ?? "");
  if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)) {
    socket.destroy();
    return;
  }
  const key = req.headers["sec-websocket-key"];
  if (!key) {
    socket.destroy();
    return;
  }
  const accept = createHash("sha1").update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
  socket.write(
    "HTTP/1.1 101 Switching Protocols\r\n" +
      "Upgrade: websocket\r\n" +
      "Connection: Upgrade\r\n" +
      `Sec-WebSocket-Accept: ${accept}\r\n` +
      "\r\n",
  );
  const ping = setInterval(() => {
    try {
      socket.write(Buffer.from([0x89, 0x00]));
    } catch {}
  }, 30_000);
  socket.on("close", () => clearInterval(ping));
  socket.on("error", () => clearInterval(ping));
}
