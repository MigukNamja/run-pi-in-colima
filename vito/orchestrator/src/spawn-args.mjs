import { DEFAULT_MODEL } from "./default-model.mjs";

export const DEFAULT_IMAGE = "sandcastle:run-pi-in-colima-afk";
export const SESSION_DIR_IN_SANDBOX = "/home/agent/workspace/.sandcastle/pi-sessions";
const USAGE =
  'usage: node spawn-one.mjs "task text" [--run-id <id>] [--close] [--model <ref>] [--image <tag>] [--base <branch>] [--attachment <path>]... [--no-proxy]';

export const RUN_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;

export class SpawnArgsError extends Error {}

const FLAG_FIELDS = {
  "--run-id": "runId",
  "--model": "model",
  "--image": "image",
  "--base": "base",
  "--attachment": "attachment",
};

function flagValue(argv, i, flag) {
  const value = argv[i];
  if (!value) throw new SpawnArgsError(`${flag} needs a value`);
  return value;
}

function runIdRefusal(runId) {
  if (runId !== undefined && !RUN_ID_PATTERN.test(runId)) {
    return `--run-id '${runId}' is not container-name safe (allowed: letters, digits, '_', '.', '-', starting alphanumeric)`;
  }
  return null;
}

export function parseSpawnArgs(argv, defaults = {}) {
  const positional = [];
  const attachments = [];
  const state = {
    close: false,
    model: defaults.model,
    image: defaults.image,
    useProxy: defaults.useProxy ?? true,
    runId: defaults.runId,
    base: defaults.base,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--close") state.close = true;
    else if (arg === "--no-proxy") state.useProxy = false;
    else if (arg in FLAG_FIELDS) {
      i += 1;
      const value = flagValue(argv, i, arg);
      if (arg === "--attachment") attachments.push(value);
      else state[FLAG_FIELDS[arg]] = value;
    } else if (arg.startsWith("--")) {
      throw new SpawnArgsError(`unknown flag '${arg}' — ${USAGE}`);
    } else {
      positional.push(arg);
    }
  }
  const task = positional.join(" ").trim();
  if (!task) throw new SpawnArgsError(USAGE);
  const refusal = runIdRefusal(state.runId);
  if (refusal) throw new SpawnArgsError(refusal);
  return { task, close: state.close, model: state.model, image: state.image, useProxy: state.useProxy, runId: state.runId, base: state.base, attachments };
}
