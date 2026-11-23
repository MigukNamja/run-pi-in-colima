import { isIP } from "node:net";
import { join, resolve } from "node:path";

const WILDCARDS = new Set(["0.0.0.0", "::", "0:0:0:0:0:0:0:0"]);

export function stewardBindHost(value = process.env.VITO_STEWARD_BIND) {
  if (value === undefined || value === "") return null;
  if (!isIP(value)) throw new Error(`VITO_STEWARD_BIND must be one IP address, got '${value}'`);
  if (WILDCARDS.has(value)) throw new Error("VITO_STEWARD_BIND refuses a wildcard address: name the one interface the sidecar reaches");
  return value;
}

export function stewardConfig(options = {}) {
  const repoRoot = options.repoRoot ?? resolve(import.meta.dirname, "..", "..", "..");
  const fallback = (key, value) => options[key] ?? value;
  return {
    repoRoot,
    runsDir: fallback("runsDir", join(repoRoot, "vito", "orchestrator", ".runs")),
    spawnOnePath: fallback("spawnOnePath", join(repoRoot, "vito", "orchestrator", "spawn-one.mjs")),
    modelsStorePath: fallback("modelsStorePath", join(repoRoot, ".sandcastle", "models.json")),
    fixturesDir: fallback("fixturesDir", join(repoRoot, "vito", "front-end", "server", "fixtures")),
    unmatchedLog: fallback("unmatchedLog", process.env.VITO_STEWARD_UNMATCHED_LOG ?? null),
    landGate: options.landGate ?? null,
    host: fallback("host", "127.0.0.1"),
    sidecarHost: fallback("sidecarHost", stewardBindHost()),
    port: fallback("port", Number(process.env.VITO_STEWARD_PORT ?? 4400)),
    ssePollMs: fallback("ssePollMs", 400),
    sseHeartbeatMs: fallback("sseHeartbeatMs", 15000),
    bodyLimitChars: fallback("bodyLimitChars", 64 * 1024),
  };
}
