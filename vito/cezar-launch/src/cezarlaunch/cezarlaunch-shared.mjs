import assert from "node:assert/strict";
import { STATE_DIR } from "../../../cezar-image/src/cezarimage/cezarimage-shared.mjs";

export const LAUNCHER_COMMAND = "bash vito/cezar-launch/launch.sh";

export const DATA_TARGET = STATE_DIR;
export const PI_AGENT_DIR = `${STATE_DIR}/pi-agent`;
export const PI_EXTRA_TOOLS = "ask_advisor,record_advisor_outcome,subagent,codemode";
export const WEB_EXTRA_TOOLS = "web_search,source_check,get_search_content";
export const BRAVE_GRANT = "BRAVE_API_KEY";
export const BRAVE_HOST = "api.search.brave.com";
export const WEB_ACCESS_ENTRY = "/opt/web-access/node_modules/pi-web-access/dist/index.js";

export const REPOS_TARGET = "/repos";

export const SCRATCH_TARGET = "/scratch";

export const SKILLS_TARGET = "/home/cezar/.agents/skills";

export const GH_CONFIG_DIR = `${STATE_DIR}/gh`;

export const CONTAINER_UID = 10001;

export const SANDBOX_TMPFS = ["--tmpfs", "/tmp:mode=1777,size=16m"];

export function sandboxRunArgs({ tag, script, mounts, env = [] }) {
  assert(typeof tag === "string" && tag.length > 0, `the sandboxed step runs out of the image ${JSON.stringify(tag)}, and the launcher hands it the tag it just required`);
  assert(typeof script === "string" && script.length > 0, `the sandboxed step runs a script (got ${JSON.stringify(script)})`);
  assert(mounts.every((m) => m.src.startsWith("/") && m.dest.startsWith("/") && ["ro", "rw"].includes(m.mode)), `every mount is an absolute host path, an absolute target and a ro or rw mode (got ${JSON.stringify(mounts)})`);
  const args = ["run", "--rm", "--network", "none", "--user", String(CONTAINER_UID), "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", ...SANDBOX_TMPFS];
  for (const entry of env) args.push("-e", entry);
  for (const m of mounts) args.push("-v", `${m.src}:${m.dest}:${m.mode}`);
  args.push("--entrypoint", "bash", tag, "-c", script);
  assert(args.includes("--network") && args[args.indexOf("--network") + 1] === "none", `the sandboxed step's argv ${JSON.stringify(args)} carries --network none, so a step that needs a network asks for one by name instead`);
  assert(args.includes(tag) && args.includes(script), `the argv runs ${JSON.stringify(tag)} with the script it was handed (built ${JSON.stringify(args)})`);
  return args;
}

export const PUBLISH_LABEL = "runpi.vito-launch.publish";

export const PUBLISH_LABEL_START = "runpi.vito-launch.publish-start";

export const PUBLISH_MIN_AGE_MS = 15 * 60_000;

export class CezarLaunchError extends Error {
  constructor(message) {
    assert(typeof message === "string", `CezarLaunchError is built with ${typeof message}, and every throw site in the launcher hands it the text the CLI writes to stderr`);
    super(message);
    this.name = "CezarLaunchError";
    assert(this instanceof CezarLaunchError, `the launcher built ${typeof this} where CezarLaunchError was wanted, and the CLI rethrows anything that is not one instead of printing its message`);
  }
}
