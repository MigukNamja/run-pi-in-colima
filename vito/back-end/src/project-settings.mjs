import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { StewardHttpError } from "./supervisor.mjs";
import { replyJson } from "./server-replies.mjs";
import { readBody } from "./server-start.mjs";

export const SETTINGS_ROUTE = "/api/vito/project/settings";

const DEFAULTS = { autoLand: false };

function settingsFile(runsDir) {
  return join(runsDir, "project-settings.json");
}

export function readSettings(runsDir) {
  const file = settingsFile(runsDir);
  if (!existsSync(file)) return { ...DEFAULTS };
  try {
    return { ...DEFAULTS, autoLand: JSON.parse(readFileSync(file, "utf8")).autoLand === true };
  } catch {
    return { ...DEFAULTS };
  }
}

export function writeSettings(runsDir, settings) {
  const next = { autoLand: settings.autoLand === true, updatedAt: new Date().toISOString() };
  mkdirSync(runsDir, { recursive: true });
  const tmp = `${settingsFile(runsDir)}.tmp`;
  writeFileSync(tmp, JSON.stringify(next));
  renameSync(tmp, settingsFile(runsDir));
  return next;
}

export async function handleSettings(req, res, ctx) {
  const dir = ctx.config.runsDir;
  if (req.method === "GET") return replyJson(res, 200, readSettings(dir));
  if (req.method !== "PUT") throw new StewardHttpError(405, "method not allowed on project settings");
  let parsed;
  try {
    parsed = JSON.parse(await readBody(req, ctx.config.bodyLimitChars));
  } catch {
    throw new StewardHttpError(400, "request body must be JSON");
  }
  if (typeof parsed?.autoLand !== "boolean") throw new StewardHttpError(400, "'autoLand' must be a boolean");
  return replyJson(res, 200, writeSettings(dir, parsed));
}
