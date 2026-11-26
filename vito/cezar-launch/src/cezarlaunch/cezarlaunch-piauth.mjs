import * as nodeFs from "node:fs";
import { join } from "node:path";

export const PI_PROVIDERS = Object.freeze({ ANTHROPIC_API_KEY: "anthropic", GREENPT_API_KEY: "greenpt", TENSORX_API_KEY: "tensorx" });
export const PLACEHOLDER = "placeholder";

export function piAuthJson(grants = []) {
  return Object.fromEntries(grants.filter((g) => PI_PROVIDERS[g.name]).map((g) => [PI_PROVIDERS[g.name], { type: "api_key", key: PLACEHOLDER }]));
}

export function writePiAuth({ home, grants, fs = nodeFs }) {
  const auth = piAuthJson(grants);
  if (Object.keys(auth).length === 0) return;
  const dir = join(home, ".cezar", "cockpit", "pi-agent");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(join(dir, "auth.json"), `${JSON.stringify(auth, null, 2)}\n`, { mode: 0o600 });
}

export const GH_API_HOST = "api.github.com";

export function ghHostsYml(grants = []) {
  if (!grants.some((g) => g.hosts?.includes(GH_API_HOST) && g.scheme === "Bearer")) return null;
  return `github.com:\n    oauth_token: ${PLACEHOLDER}\n    user: vito\n    git_protocol: https\n`;
}

export function writeGhConfig({ home, grants, fs = nodeFs, notice = () => {} }) {
  const yml = ghHostsYml(grants);
  if (yml === null) return notice("no Bearer grant bound to api.github.com: gh in the cockpit stays unauthenticated (add an api.github.com-only secret with scheme bearer and --grant it)");
  const dir = join(home, ".cezar", "cockpit", "gh");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(join(dir, "hosts.yml"), yml, { mode: 0o600 });
}
