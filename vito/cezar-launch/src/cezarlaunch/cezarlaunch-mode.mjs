import assert from "node:assert/strict";
import { CezarLaunchError, LAUNCHER_COMMAND } from "./cezarlaunch-shared.mjs";

export function detectSandbox({ env = process.env, exists }) {
  assert(typeof exists === "function", `detectSandbox asks ${typeof exists} about the container marker file, and every caller hands it a filesystem probe`);
  assert(typeof env === "object", `detectSandbox reads the sandbox flag out of ${typeof env}, and its callers pass the process env or a test's own`);
  return exists("/.dockerenv") || env.SANDCASTLE_SANDBOX === "1";
}

export function decideMode({ platform, inSandbox, requested }) {
  assert(typeof platform === "string", `decideMode decides for the host ${JSON.stringify(platform)}, and the refusal below names it, so a non-string host would refuse with an undefined in the message`);
  assert(inSandbox === undefined || typeof inSandbox === "boolean", `decideMode was told the sandbox answer is ${JSON.stringify(inSandbox)}, and every caller passes detectSandbox's true or false`);
  if (requested !== undefined && requested !== "bare" && requested !== "container") {
    throw new CezarLaunchError(`unknown mode ${JSON.stringify(requested)}: use bare or container`);
  }
  if (inSandbox) {
    if (requested === "container") throw new CezarLaunchError("a sandbox has no docker: start Cezar bare here");
    return "bare";
  }
  if (platform !== "darwin") throw new CezarLaunchError(`unsupported host ${platform}: Cezar runs bare only inside a sandbox`);
  if (requested === "bare") {
    throw new CezarLaunchError(`refusing a bare Cezar start on the macOS host: run ${LAUNCHER_COMMAND} <sha> instead`);
  }
  return "container";
}
