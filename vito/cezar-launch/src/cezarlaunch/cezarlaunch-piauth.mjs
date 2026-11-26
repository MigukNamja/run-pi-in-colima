import * as nodeFs from "node:fs";
import { join } from "node:path";

export const PI_PROVIDERS = Object.freeze({ ANTHROPIC_API_KEY: "anthropic" });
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
