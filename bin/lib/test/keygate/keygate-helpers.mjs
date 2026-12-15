import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launchScript, makeLauncherSandbox, npxLog, refusalLine, rmFixtureSync } from "../launcherfixture.mjs";

export { launchScript, npxLog, refusalLine, rmFixtureSync };

export function setEnv(dir, envContent) {
  const f = join(dir, ".sandcastle", ".env");
  if (envContent === null) rmSync(f, { force: true });
  else if (envContent !== undefined) writeFileSync(f, envContent);
  if (existsSync(f)) chmodSync(f, 0o600);
}

export function keygateSandbox(envContent, store = {}) {
  const dir = makeLauncherSandbox({ prefix: "keygate", store });
  setEnv(dir, envContent);
  return dir;
}

export const scrubbed = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");
export const dockerLog = (dir) => (existsSync(join(dir, "docker.log")) ? readFileSync(join(dir, "docker.log"), "utf8") : "");
