import * as nodeFs from "node:fs";
import { join } from "node:path";
import { PLACEHOLDER } from "./cezarlaunch-piauth.mjs";
import { BRAVE_GRANT, BRAVE_HOST, CezarLaunchError, WEB_ACCESS_ENTRY } from "./cezarlaunch-shared.mjs";

export const WEB_CONFIG = "web-search.json";
export const WEB_EXTENSION = join("extensions", "pi-web-access.js");
export const WEB_FILES = [WEB_CONFIG, WEB_EXTENSION];

export function requireBraveGrant({ grants = [] }) {
  const grant = grants.find((g) => g.name === BRAVE_GRANT);
  if (!grant) throw new CezarLaunchError(`--web needs the ${BRAVE_GRANT} grant: add a Cezar secret named ${BRAVE_GRANT} bound to ${BRAVE_HOST} (header X-Subscription-Token, scheme raw) and pass --grant ${BRAVE_GRANT}`);
  if (!grant.hosts?.includes(BRAVE_HOST)) throw new CezarLaunchError(`the ${BRAVE_GRANT} grant is not bound to ${BRAVE_HOST}: rebind the secret to ${BRAVE_HOST} before using --web`);
  return grant;
}

export function webSearchConfig() {
  return {
    provider: "brave",
    braveApiKey: PLACEHOLDER,
    toolActivation: "eager",
    webSearch: { allowedProviders: ["brave"] },
    tools: { fetchContent: { enabled: false } },
    ssrf: { trustEnvProxy: true },
  };
}

export const webExtensionSource = () => `export { default } from ${JSON.stringify(WEB_ACCESS_ENTRY)};\n`;

export function clearWeb({ dest, fs = nodeFs }) {
  for (const f of WEB_FILES) fs.rmSync(join(dest, f), { force: true });
}

export function writeWeb({ dest, fs = nodeFs }) {
  fs.mkdirSync(join(dest, "extensions"), { recursive: true, mode: 0o700 });
  const files = [[WEB_CONFIG, `${JSON.stringify(webSearchConfig(), null, 2)}\n`], [WEB_EXTENSION, webExtensionSource()]];
  for (const [f, text] of files) {
    fs.rmSync(join(dest, f), { force: true });
    fs.writeFileSync(join(dest, f), text, { mode: 0o444 });
  }
}

export function applyWeb({ web, dest, fs = nodeFs }) {
  if (web) writeWeb({ dest, fs });
  else clearWeb({ dest, fs });
}
