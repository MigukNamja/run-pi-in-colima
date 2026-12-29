import assert from "node:assert/strict";

export const IMAGE_NAME = "vito-cezar";

export const SHA_LABEL = "runpi.cezar-image.sha";
export const SOURCES_LABEL = "runpi.cezar-image.sources";

export const FORK_BRANCH = "vito";

export const STATE_DIR = "/state";

export const EXPORT_ENV = "CEZ_SECRETS_EXPORT";

export const HOSTED_MARKER_ENV = "CEZ_HOSTED";

export const EXPORT_PATH = `${STATE_DIR}/secrets-export.json`;

export const REFUSED_ENV = ["CEZ_HANDOFF_FILE"];

export const COCKPIT_ENTRY = "/opt/cezar/packages/cezar/dist/index.js";

export const FORWARDER_ENTRY = "/opt/entry/cezarimage-forward.mjs";

export const COCKPIT_PORT = 4321;

export const COCKPIT_HOST = "127.0.0.1";

export const FORWARD_INTERFACE = "eth0";

export const COCKPIT_FLAGS = ["--no-open", "--port", String(COCKPIT_PORT), "--bind-host", COCKPIT_HOST];

export const KEY_ENV_PATTERN = /KEY|TOKEN|SECRET|PASSWORD/i;

export class CezarImageError extends Error {
  constructor(message) {
    super(message);
    assert(typeof message === "string", `CezarImageError carries ${typeof message} as its message, and every throw site names its refusal in words the CLI prints verbatim`);
    this.name = "CezarImageError";
    assert(this.name === "CezarImageError", `the error names itself ${this.name}, and the entry's catch prints CezarImageError messages while rethrowing anything else by class`);
  }
}

export const EMBED_FORWARD_ENV = "CEZ_EMBED_FORWARD";

export const EMBED_LOOPBACK = Object.freeze({ listen: "127.0.0.1", port: 8080 });

export const SYSTEMONE_FORWARD_ENV = "CEZ_SYSTEMONE_FORWARD";

export const SYSTEMONE_LOOPBACK = Object.freeze({ listen: "127.0.0.1", port: 8009 });

export const SPLASH_FORWARD_ENV = "CEZ_SPLASH_FORWARD";

export const SPLASH_LOOPBACK = Object.freeze({ listen: "127.0.0.1", port: 8010 });

export const SEARXNG_FORWARD_ENV = "CEZ_SEARXNG_FORWARD";

export const SEARXNG_LOOPBACK = Object.freeze({ listen: "127.0.0.1", port: 8011 });
