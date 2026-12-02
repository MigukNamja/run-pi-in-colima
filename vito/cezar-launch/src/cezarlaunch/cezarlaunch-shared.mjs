import { STATE_DIR } from "../../../cezar-image/src/cezarimage/cezarimage-shared.mjs";

export const LAUNCHER_COMMAND = "bash vito/cezar-launch/launch.sh";

export const DATA_TARGET = STATE_DIR;
export const PI_AGENT_DIR = `${STATE_DIR}/pi-agent`;
export const PI_EXTRA_TOOLS = "ask_advisor,record_advisor_outcome,subagent";

export const REPOS_TARGET = "/repos";

export const SKILLS_TARGET = "/home/cezar/.agents/skills";

export const GH_CONFIG_DIR = `${STATE_DIR}/gh`;

export const CONTAINER_UID = 10001;

export const PUBLISH_LABEL = "runpi.vito-launch.publish";

export const PUBLISH_LABEL_START = "runpi.vito-launch.publish-start";

export const PUBLISH_MIN_AGE_MS = 15 * 60_000;

export class CezarLaunchError extends Error {
  constructor(message) {
    super(message);
    this.name = "CezarLaunchError";
  }
}
