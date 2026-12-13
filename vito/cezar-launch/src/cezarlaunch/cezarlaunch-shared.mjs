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
