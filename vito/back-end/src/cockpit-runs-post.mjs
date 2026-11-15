import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeAttachments, removeStaging } from "./cockpit-attachstage.mjs";
import { readTaskBody, replyJson } from "./cockpit-http.mjs";

const DEFAULT_WORKFLOW = "quick-task";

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

export async function answerRunsPost(req, res, ctx) {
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
