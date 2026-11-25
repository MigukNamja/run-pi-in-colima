export const LAUNCHER_COMMAND = "bash vito/cezar-launch/launch.sh";

export const KEYCHAIN_SERVICE = "cezar";

export const KEYCHAIN_ACCOUNT = "secrets-data-key";

export const DATA_TARGET = "/home/cezar/.cezar";

export const CONTAINER_UID = 10001;

export class CezarLaunchError extends Error {
  constructor(message) {
    super(message);
    this.name = "CezarLaunchError";
  }
}
