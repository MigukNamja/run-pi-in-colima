import { CezarLaunchError, LAUNCHER_COMMAND } from "./cezarlaunch-shared.mjs";

export function detectSandbox({ env = process.env, exists }) {
  return exists("/.dockerenv") || env.SANDCASTLE_SANDBOX === "1";
}

export function decideMode({ platform, inSandbox, requested }) {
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
