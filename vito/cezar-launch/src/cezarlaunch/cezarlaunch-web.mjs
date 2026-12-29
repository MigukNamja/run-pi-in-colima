import assert from "node:assert/strict";
import * as nodeFs from "node:fs";
import { join } from "node:path";
import { SEARXNG_LOOPBACK } from "../../../cezar-image/src/cezarimage/cezarimage-shared.mjs";
import { PLACEHOLDER } from "./cezarlaunch-piauth.mjs";
import { BRAVE_GRANT, BRAVE_HOST, CezarLaunchError, WEB_ACCESS_ENTRY } from "./cezarlaunch-shared.mjs";

export const WEB_CONFIG = "web-search.json";
export const WEB_EXTENSION = join("extensions", "pi-web-access.js");
export const WEB_FILES = [WEB_CONFIG, WEB_EXTENSION];

export function requireBraveGrant({ grants = [] }) {
  assert(Array.isArray(grants), `requireBraveGrant looked for the ${BRAVE_GRANT} grant in ${JSON.stringify(grants)}, and the caller hands it the grants the CLI collected`);
  const grant = grants.find((g) => g.name === BRAVE_GRANT);
  if (!grant) throw new CezarLaunchError(`--web needs the ${BRAVE_GRANT} grant: add a Cezar secret named ${BRAVE_GRANT} bound to ${BRAVE_HOST} (header X-Subscription-Token, scheme raw) and pass --grant ${BRAVE_GRANT}`);
  if (!grant.hosts?.includes(BRAVE_HOST)) throw new CezarLaunchError(`the ${BRAVE_GRANT} grant is not bound to ${BRAVE_HOST}: rebind the secret to ${BRAVE_HOST} before using --web`);
  assert(Array.isArray(grant.hosts), `requireBraveGrant accepted the ${BRAVE_GRANT} grant bound to ${JSON.stringify(grant.hosts)}, and the caller hands that host list to the credential proxy that signs the request`);
  return grant;
}

export function webSearchConfig({ search = null } = {}) {
  assert(search === null || typeof search === "string", `webSearchConfig renders the search route ${JSON.stringify(search)}, and launch hands it the target the proxy route was armed with or nothing when the route is off`);
  const config = search
    ? {
      braveApiKey: PLACEHOLDER,
      searxngBaseUrl: `http://127.0.0.1:${SEARXNG_LOOPBACK.port}`,
      toolActivation: "eager",
      webSearch: {
        allowedProviders: ["brave", "searxng"],
        searchRouting: { providers: ["brave", "searxng"], fallbackOn: ["quota", "transient", "network", "invalid-response", "unsupported", "empty"] },
      },
      tools: { fetchContent: { enabled: false } },
      ssrf: { trustEnvProxy: true },
    }
    : {
      provider: "brave",
      braveApiKey: PLACEHOLDER,
      toolActivation: "eager",
      webSearch: { allowedProviders: ["brave"] },
      tools: { fetchContent: { enabled: false } },
      ssrf: { trustEnvProxy: true },
    };
  const serialised = JSON.stringify(config, null, 2);
  assert(serialised.includes(PLACEHOLDER), `webSearchConfig serialised ${JSON.stringify(serialised)}, and a config that lost the placeholder would leave the extension with no api key to start`);
  assert(serialised.startsWith("{") && serialised.endsWith("}"), `webSearchConfig serialised ${JSON.stringify(serialised)}, and the file it is written to has to be one JSON object`);
  return config;
}

export const webExtensionSource = () => {
  const source = `export { default } from ${JSON.stringify(WEB_ACCESS_ENTRY)};\n`;
  assert(source.includes(JSON.stringify(WEB_ACCESS_ENTRY)), `webExtensionSource built ${JSON.stringify(source)}, and the pi loader follows that re-export to find the extension's code`);
  assert(source.endsWith("\n"), `webExtensionSource built ${JSON.stringify(source)}, and a source file without a trailing newline is not the file the module loader was handed`);
  return source;
};

export function clearWeb({ dest, fs = nodeFs }) {
  assert(typeof dest === "string", `clearWeb removes the web-search files under ${JSON.stringify(dest)}, and launch hands it the container home it just mounted`);
  assert(WEB_FILES.every((f) => typeof f === "string" && !f.includes("..")), `clearWeb removes ${JSON.stringify(WEB_FILES)} under ${JSON.stringify(dest)}, and a name carrying a parent hop would delete outside the home it was given`);
  for (const f of WEB_FILES) fs.rmSync(join(dest, f), { force: true });
}

export function writeWeb({ dest, fs = nodeFs, search = null }) {
  assert(typeof dest === "string", `writeWeb writes the web-search files under ${JSON.stringify(dest)}, and launch hands it the container home it just mounted`);
  assert(Array.isArray(WEB_FILES), `writeWeb writes ${JSON.stringify(WEB_FILES)}, and clearWeb removes exactly the same list, so a non-array here would leave a stale file behind`);
  fs.mkdirSync(join(dest, "extensions"), { recursive: true, mode: 0o700 });
  const files = [[WEB_CONFIG, `${JSON.stringify(webSearchConfig({ search }), null, 2)}\n`], [WEB_EXTENSION, webExtensionSource()]];
  for (const [f, text] of files) {
    fs.rmSync(join(dest, f), { force: true });
    fs.writeFileSync(join(dest, f), text, { mode: 0o444 });
  }
}

export function applyWeb({ web, search = null, dest, fs = nodeFs }) {
  assert(typeof dest === "string", `applyWeb points the web-search files at ${JSON.stringify(dest)}, and its caller hands it the container home the pi config lives under`);
  assert(typeof fs === "object", `applyWeb writes the web-search files with ${typeof fs}, and both branches below hand that same filesystem to writeWeb or clearWeb`);
  if (web) writeWeb({ dest, fs, search });
  else clearWeb({ dest, fs });
}
