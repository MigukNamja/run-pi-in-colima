import assert from "node:assert/strict";
import * as nodeFs from "node:fs";
import { join } from "node:path";

export const PI_PROVIDERS = Object.freeze({ ANTHROPIC_API_KEY: "anthropic", GREENPT_API_KEY: "greenpt", TENSORX_API_KEY: "tensorx", SPLASH_API_KEY: "splash-m5nano" });
export const PLACEHOLDER = "placeholder";

export function piAuthJson(grants = []) {
  assert(Array.isArray(grants), `piAuthJson turns ${JSON.stringify(grants)} into the container's credential file, and its caller hands it the grants the CLI collected`);
  const auth = Object.fromEntries(grants.filter((g) => PI_PROVIDERS[g.name]).map((g) => [PI_PROVIDERS[g.name], { type: "api_key", key: PLACEHOLDER }]));
  assert(Object.keys(auth).every((provider) => Object.values(PI_PROVIDERS).includes(provider)), `piAuthJson wrote credentials for ${JSON.stringify(Object.keys(auth))}, and the container only knows the providers this table names`);
  return auth;
}

export function writePiAuth({ home, grants, fs = nodeFs }) {
  assert(typeof home === "string", `writePiAuth writes the credentials of ${JSON.stringify(home)}, and the caller hands it the home whose pi agent has to start authenticated`);
  const auth = piAuthJson(grants);
  if (Object.keys(auth).length === 0) return;
  const dir = join(home, ".cezar", "cockpit", "pi-agent");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const text = `${JSON.stringify(auth, null, 2)}\n`;
  assert(text.includes(PLACEHOLDER), `writePiAuth is about to write ${JSON.stringify(text)}, and every key in the container's auth.json is the placeholder the credential proxy swaps out`);
  fs.writeFileSync(join(dir, "auth.json"), text, { mode: 0o600 });
}

export const GH_API_HOST = "api.github.com";

export function ghHostsYml(grants = []) {
  assert(Array.isArray(grants), `ghHostsYml reads ${JSON.stringify(grants)} for a github token, and its caller hands it the grants the CLI collected`);
  if (!grants.some((g) => g.hosts?.includes(GH_API_HOST) && g.scheme === "Bearer")) return null;
  const yml = `github.com:\n    oauth_token: ${PLACEHOLDER}\n    user: vito\n    git_protocol: https\n`;
  assert(yml.startsWith("github.com:\n"), `ghHostsYml answered ${JSON.stringify(yml)}, and gh reads only the file whose top-level key is the host the token belongs to`);
  return yml;
}

export function writeGhConfig({ home, grants, fs = nodeFs, notify = () => {} }) {
  assert(typeof home === "string", `writeGhConfig writes the gh credentials of ${JSON.stringify(home)}, and launch hands it the home the cockpit's config directory lives under`);
  assert(typeof notify === "function", `writeGhConfig reports ${typeof notify} when there is no github grant to write, and its caller hands it the writer that prints the notice`);
  const yml = ghHostsYml(grants);
  if (yml === null) return notify("no Bearer grant bound to api.github.com: gh in the cockpit stays unauthenticated (add an api.github.com-only secret with scheme bearer and --grant it)");
  const dir = join(home, ".cezar", "cockpit", "gh");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(join(dir, "hosts.yml"), yml, { mode: 0o600 });
}
