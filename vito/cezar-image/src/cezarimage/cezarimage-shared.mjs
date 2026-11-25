export const IMAGE_NAME = "vito-cezar";

export const SHA_LABEL = "runpi.cezar-image.sha";

export const FORK_BRANCH = "vito";

export const HANDOFF_PATH = "/run/vito-handoff/data-key";

export const HANDOFF_ENV = "CEZ_HANDOFF_FILE";

export const COCKPIT_ENTRY = "/opt/cezar/packages/cezar/dist/index.js";

export const KEY_ENV_PATTERN = /KEY|TOKEN|SECRET|PASSWORD/i;

export class CezarImageError extends Error {
  constructor(message) {
    super(message);
    this.name = "CezarImageError";
  }
}
