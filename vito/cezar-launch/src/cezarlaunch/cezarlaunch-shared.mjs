import { STATE_DIR } from "../../../cezar-image/src/cezarimage/cezarimage-shared.mjs";

export const LAUNCHER_COMMAND = "bash vito/cezar-launch/launch.sh";

export const DATA_TARGET = STATE_DIR;

export const CONTAINER_UID = 10001;

export const PUBLISH_LABEL = "runpi.vito-launch.publish";

export class CezarLaunchError extends Error {
  constructor(message) {
    super(message);
    this.name = "CezarLaunchError";
  }
}
