export const NETWORK_ALIAS = "vitoproxy";

export const PROXY_PORT = 3128;

export const PROXY_LABEL = "runpi.vitoproxy";

export const PROXY_LABEL_START = "runpi.vitoproxy-start";

export const SECRET_SOURCE = "cezar";

export const HANDOFF_CHANNELS = Object.freeze(["stdin", "tmpfs-0600"]);

export const REFUSED_HANDOFF_CHANNELS = Object.freeze(["env", "argv"]);

export const KEY_BACKEND_REQUIRED = "keychain";

export class VitoProxyError extends Error {
  constructor(message) {
    super(message);
    this.name = "VitoProxyError";
  }
}
