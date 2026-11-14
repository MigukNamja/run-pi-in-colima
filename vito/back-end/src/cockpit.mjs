import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { readRunRecordOr, RunRecordError, titleOf, validRunId } from "./runs.mjs";
import { DEFAULT_MODEL } from "../../orchestrator/src/default-model.mjs";
import { safeAttachmentName } from "../../orchestrator/src/attachments.mjs";
import { isDiscoveryRunner, piModelCatalog, unavailableCatalog } from "./models.mjs";
import { acceptKey, closeFrame, createFrameReader, isTerminalStatus, OP_CLOSE, OP_PING, OP_TEXT, parseRunTopic, pongFrame, runErrorFrame, runEventFrame, WsFrameError } from "./wsframes.mjs";

const API_PREFIX = "/api/v1";

const RUNS_POST_PATTERN = /^\/(?:p\/[^/]+\/)?runs$/;
const RUN_READ_PATTERN = /^\/(?:p\/[^/]+\/)?runs\/([^/]+)$/;
const TELEMETRY_POST_PATTERN = /^\/telemetry\/(?:page|event|error)$/;
const SSE_PATTERN = /^\/(?:p\/[^/]+\/)?(?:workspace\/)?(?:events|webhooks\/events)$/;
const WS_PATH = `${API_PREFIX}/ws`;
const WS_PING_MS = 30_000;

const DEFAULT_WORKFLOW = "quick-task";
const MAX_ATTACHMENTS_PER_MESSAGE = 20;
const MAX_ATTACHMENTS_TOTAL_BASE64 = 28_000_000;
const ATTACHMENT_UPLOAD_MISSING = "attachment upload expired — attach the file again";
const IGNORED_CREATE_KEYS = [
  "autonomous",
  "generateFollowups",
  "worktree",
  "newBranch",
  "branch",
  "agentProfile",
  "reasoningEffort",
  "systemPrompt",
  "todoId",
];
const EXTENSION_FOR_MEDIA_TYPE = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/svg+xml": "svg",
  "application/pdf": "pdf",
  "text/plain": "txt",
  "text/markdown": "md",
  "text/csv": "csv",
  "application/json": "json",
  "application/zip": "zip",
  "text/html": "html",
};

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

function fixtureIndexByFile(fixturesDir) {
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
  return { indexPath, byFile };
}

export function loadFixtureTable(fixturesDir, allowlist = COCKPIT_FIXTURE_ALLOWLIST) {
  const { indexPath, byFile } = fixtureIndexByFile(fixturesDir);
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

const RUNS_POST_REFUSALS = [
  refuseBodyShape,
  refuseTask,
  refuseRunner,
  refuseWorkflow,
  refuseSteps,
  refuseVariants,
  refuseDispatch,
  refuseReadOnly,
  refuseModel,
  refuseBaseBranch,
];

function runsPostRefusal(body) {
  for (const refuse of RUNS_POST_REFUSALS) {
    const error = refuse(body);
    if (error) return { error };
  }
  return null;
}

function refuseBodyShape(body) {
  if (body === null || body === undefined || typeof body !== "object" || Array.isArray(body)) {
    return 'task is required (POST JSON {"task": "…"})';
  }
  return null;
}

function refuseTask(body) {
  if (typeof body.task !== "string" || body.task.trim() === "") {
    return 'task is required (POST JSON {"task": "…"})';
  }
  return null;
}

function refuseRunner(body) {
  if (body.runner !== undefined && body.runner !== "pi") {
    return `runner '${body.runner}' is not wired in the Vito steward — only 'pi' starts a run, so the run was not created`;
  }
  return null;
}

function refuseWorkflow(body) {
  if (body.workflow !== undefined && (typeof body.workflow !== "string" || body.workflow !== DEFAULT_WORKFLOW)) {
    return `workflow '${body.workflow}' is not wired in the Vito steward — only the built-in '${DEFAULT_WORKFLOW}' starts a run, so the run was not created`;
  }
  return null;
}

function refuseSteps(body) {
  if (body.steps !== undefined) {
    return "steps (skills) are not wired in the Vito steward — the run was not created";
  }
  return null;
}

function refuseVariants(body) {
  if (body.variants === undefined) return null;
  if (!Number.isInteger(body.variants) || body.variants < 1) {
    return "variants must be a positive integer";
  }
  if (body.variants > 1) {
    return `variants ${body.variants} is not wired in the Vito steward — one run at a time, so the run was not created`;
  }
  return null;
}

function refuseDispatch(body) {
  if (body.dispatch != null) {
    return "dispatch is not wired in the Vito steward — the run was not created";
  }
  return null;
}

function refuseReadOnly(body) {
  if (body.readOnly === true) {
    return "readOnly (Ask) is not wired in the Vito steward — the run was not created";
  }
  return null;
}

function refuseModel(body) {
  if (body.model !== undefined && (typeof body.model !== "string" || body.model.trim() === "")) {
    return "model must be a non-empty string when given";
  }
  return null;
}

function refuseBaseBranch(body) {
  if (body.baseBranch !== undefined && (typeof body.baseBranch !== "string" || body.baseBranch.trim() === "")) {
    return "baseBranch must be a non-empty string when given";
  }
  return null;
}

function decodeAttachments(images, stagingDir) {
  if (images === undefined) return { paths: [] };
  const shapeError = attachmentsShapeError(images);
  if (shapeError) return { error: shapeError };
  const state = {
    taken: new Set(existsSync(stagingDir) ? readdirSync(stagingDir) : []),
    paths: [],
    totalBase64: 0,
  };
  for (const entry of images) {
    const error = stageAttachment(entry, stagingDir, state);
    if (error) return { error };
  }
  return { paths: state.paths };
}

function attachmentsShapeError(images) {
  if (!Array.isArray(images)) return "images must be a list of attachments";
  if (images.length > MAX_ATTACHMENTS_PER_MESSAGE) {
    return `${images.length} attachments exceed the limit of ${MAX_ATTACHMENTS_PER_MESSAGE} per message`;
  }
  return null;
}

function stageAttachment(entry, stagingDir, state) {
  const shapeError = attachmentShapeError(entry, state.totalBase64);
  if (shapeError) return shapeError;
  state.totalBase64 += entry.data.length;
  const name = attachmentStagingName(entry, state);
  let bytes;
  try {
    bytes = Buffer.from(entry.data, "base64");
  } catch {
    return "each attachment's data must be base64";
  }
  const file = join(stagingDir, name);
  writeFileSync(file, bytes);
  state.paths.push(file);
  return null;
}

function attachmentShapeError(entry, totalBase64) {
  return (
    attachmentObjectError(entry) ??
    attachmentMediaTypeError(entry) ??
    attachmentDataError(entry) ??
    attachmentNameError(entry) ??
    attachmentTotalError(entry, totalBase64)
  );
}

function attachmentObjectError(entry) {
  if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
    return "each attachment must be an object";
  }
  if (entry.uploadId !== undefined) {
    return `${ATTACHMENT_UPLOAD_MISSING} (this steward keeps no staged uploads — send the bytes inline)`;
  }
  return null;
}

function attachmentMediaTypeError(entry) {
  if (typeof entry.mediaType !== "string" || !/^[\w.+-]+\/[\w.+-]+$/.test(entry.mediaType)) {
    return "each attachment needs a mediaType like image/png";
  }
  return null;
}

function attachmentDataError(entry) {
  if (typeof entry.data !== "string" || entry.data.length === 0 || entry.data.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(entry.data)) {
    return "each attachment's data must be base64";
  }
  return null;
}

function attachmentNameError(entry) {
  if (entry.name !== undefined && (typeof entry.name !== "string" || entry.name.length > 255)) {
    return "attachment name must be a string of at most 255 characters";
  }
  return null;
}

function attachmentTotalError(entry, totalBase64) {
  if (totalBase64 + entry.data.length > MAX_ATTACHMENTS_TOTAL_BASE64) {
    return "attachments too large — the inline base64 crosses the contract's total";
  }
  return null;
}

function attachmentStagingName(entry, state) {
  let name = null;
  try {
    name = entry.name !== undefined ? safeAttachmentName(entry.name) : null;
  } catch {
    name = null;
  }
  if (!name || name === "." || name === "..") {
    const ext = EXTENSION_FOR_MEDIA_TYPE[entry.mediaType] ?? "bin";
    name = `attachment-${state.paths.length + 1}.${ext}`;
  }
  name = uniqueStagingName(name, state.taken);
  state.taken.add(name);
  return name;
}

function uniqueStagingName(name, taken) {
  if (!taken.has(name)) return name;
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  for (let n = 2; ; n++) {
    const candidate = `${stem}-${n}${ext}`;
    if (!taken.has(candidate)) return candidate;
  }
}

function removeStaging(dir) {
  if (!dir) return;
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {}
}

function attachmentNames(record) {
  const rows = Array.isArray(record.attachments) ? record.attachments : [];
  return rows
    .map((a) => (a && typeof a.name === "string" ? a.name : null))
    .filter((name) => name !== null);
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
    finishedAt: record.closedAt,
    tokensUsed: 0,
    archived: false,
    branch: record.branch,
    steps: [],
  };
  if (record.model) body.model = record.model;
  if (record.baseBranch) body.baseBranch = record.baseBranch;
  if (record.startedAt) body.startedAt = record.startedAt;
  if (record.closedAt) body.closedAt = record.closedAt;
  if (typeof record.worktree === "string") body.worktreePath = record.worktree;
  if (typeof record.container?.name === "string") body.container = { name: record.container.name };
  const names = attachmentNames(record);
  if (names.length > 0) body.taskImages = names;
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

async function answerRunsPost(req, res, ctx) {
  const body = await readTaskBody(req);
  const refusal = runsPostRefusal(body);
  if (refusal) return replyJson(res, 400, refusal);
  const stagingDir = mkdtempSync(join(tmpdir(), "vito-steward-attachments-"));
  const decoded = decodeAttachments(body.images, stagingDir);
  if (decoded.error) {
    removeStaging(stagingDir);
    return replyJson(res, 400, { error: decoded.error });
  }
  const warnings = IGNORED_CREATE_KEYS.filter((key) => body[key] !== undefined && body[key] !== null)
    .map((key) => `${key} is not wired in the Vito steward — the run started without it`);
  let id;
  try {
    id = ctx.supervisor.start(body.task.trim(), {
      model: body.model ? body.model.trim() : undefined,
      base: body.baseBranch ? body.baseBranch.trim() : undefined,
      attachments: decoded.paths,
    });
  } catch (e) {
    removeStaging(stagingDir);
    throw e;
  }
  removeStaging(ctx.attachmentStaging);
  ctx.attachmentStaging = stagingDir;
  return replyJson(res, 201, { id, ...(warnings.length > 0 ? { warnings } : {}) });
}

const LIVE_ROUTE_HEAD = [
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
    attachmentStaging: null,
  };

  return {
    request: (req, res, url) => cockpitRequest(req, res, url, ctx),
    upgrade: (req, socket) => cockpitUpgrade(req, socket, ctx),
    table: fixtureTable,
    dispose: () => {
      removeStaging(ctx.attachmentStaging);
      ctx.attachmentStaging = null;
    },
  };
}

function routeReply(req, res, url, ctx, route, hit) {
  if (route.kind === "live-health") return replyJson(res, 200, liveHealth(ctx));
  if (route.kind === "live-config") return replyJson(res, 200, liveConfig());
  if (route.kind === "live-providers") return replyJson(res, 200, liveProviderStatus(ctx));
  if (route.kind === "live-models") return answerModels(res, url, ctx);
  if (route.kind === "run-read") return answerRunRead(res, hit.id, ctx.config.runsDir);
  if (route.kind === "fixture") return serveFixtureBytes(res, route.row);
  if (route.kind === "runs-create") return answerRunsPost(req, res, ctx);
  if (route.kind === "telemetry-drop") return res.writeHead(204).end();
  if (route.kind === "sse") return serveIdleSse(res, ctx.streams);
  return null;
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

function cockpitUpgrade(req, socket, ctx) {
  if (!acceptsWebSocket(req, socket)) {
    socket.destroy();
    return;
  }
  serveRunSocket(socket, ctx);
}

function acceptsWebSocket(req, socket) {
  const { pathname } = new URL(req.url ?? "/", "http://127.0.0.1");
  if (pathname !== WS_PATH) return false;
  const host = String(req.headers.host ?? "");
  if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)) return false;
  const key = req.headers["sec-websocket-key"];
  if (!key) return false;
  socket.write(
    "HTTP/1.1 101 Switching Protocols\r\n" +
      "Upgrade: websocket\r\n" +
      "Connection: Upgrade\r\n" +
      `Sec-WebSocket-Accept: ${acceptKey(String(key))}\r\n` +
      "\r\n",
  );
  return true;
}

function serveRunSocket(socket, ctx) {
  const conn = { socket, ctx, tails: new Map(), closed: false, ping: null, reader: createFrameReader(), writeFrame: null, close: null };
  conn.writeFrame = (frame) => {
    if (conn.closed) return;
    try {
      socket.write(frame);
    } catch {}
  };
  conn.close = () => closeRunSocket(conn);
  conn.ping = setInterval(() => {
    try {
      socket.write(Buffer.from([0x89, 0x00]));
    } catch {}
  }, WS_PING_MS);
  ctx.streams.add(conn.close);
  socket.on("data", (chunk) => absorbSocketChunk(conn, chunk));
  socket.on("close", conn.close);
  socket.on("error", conn.close);
}

function closeRunSocket(conn) {
  if (conn.closed) return;
  conn.closed = true;
  clearInterval(conn.ping);
  for (const timer of conn.tails.values()) clearInterval(timer);
  conn.tails.clear();
  conn.ctx.streams.delete(conn.close);
  conn.socket.destroy();
}

function absorbSocketChunk(conn, chunk) {
  let frames;
  try {
    frames = conn.reader.push(chunk);
  } catch (error) {
    if (!(error instanceof WsFrameError)) throw error;
    conn.close();
    return;
  }
  for (const frame of frames) {
    if (conn.closed) return;
    if (frame.opcode === OP_CLOSE) {
      conn.writeFrame(closeFrame());
      conn.close();
      return;
    }
    if (frame.opcode === OP_PING) conn.writeFrame(pongFrame(frame.payload));
    if (frame.opcode === OP_TEXT) routeSocketMessage(conn, socketMessageOf(frame.payload));
  }
}

function socketMessageOf(payload) {
  try {
    const message = JSON.parse(payload.toString("utf8"));
    return typeof message === "object" && message !== null ? message : null;
  } catch {
    return null;
  }
}

function routeSocketMessage(conn, message) {
  if (!message) return;
  if (message.type === "subscribe" && typeof message.topic === "string") {
    subscribeRunTopic(conn, message.topic);
    return;
  }
  if (message.type === "unsubscribe" && typeof message.topic === "string") stopTail(conn, message.topic);
}

function subscribeRunTopic(conn, topic) {
  const id = parseRunTopic(topic);
  if (id === null || !validRunId(id)) {
    conn.writeFrame(runErrorFrame(topic, `unknown topic '${topic}'`));
    return;
  }
  startTail(conn, topic, id);
}

function stopTail(conn, topic) {
  const timer = conn.tails.get(topic);
  if (!timer) return;
  clearInterval(timer);
  conn.tails.delete(topic);
}

function startTail(conn, topic, id) {
  if (conn.tails.has(topic)) return;
  const tail = { topic, id, last: null };
  const timer = setInterval(() => tickTail(conn, tail), conn.ctx.config.ssePollMs);
  timer.unref?.();
  conn.tails.set(topic, timer);
  tickTail(conn, tail);
}

function tickTail(conn, tail) {
  let record = null;
  try {
    record = readRunRecordOr(conn.ctx.config.runsDir, tail.id);
  } catch (error) {
    conn.writeFrame(runErrorFrame(tail.topic, error instanceof RunRecordError ? error.message : String(error)));
    stopTail(conn, tail.topic);
    return;
  }
  if (!record) {
    if (tail.last === null) conn.writeFrame(runErrorFrame(tail.topic, `unknown run '${tail.id}'`));
    stopTail(conn, tail.topic);
    return;
  }
  if (tail.last === null || record.status !== tail.last.status) {
    conn.writeFrame(runEventFrame(tail.topic, record));
    tail.last = { status: record.status, updatedAt: record.updatedAt ?? null };
  }
  if (isTerminalStatus(record.status)) stopTail(conn, tail.topic);
}
