import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

export class StewardHttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export const STDERR_CAPTURE_CHARS = 4000;

export function tailChars(text, cap) {
  return text.length <= cap ? text : text.slice(text.length - cap);
}

export function missingModelsMessage(modelsJson) {
  return `ERROR: ${modelsJson} missing — run bin/init-repo.sh to provision (it copies your host provider config into the repo).`;
}

export function preflightOrchestrator({ repoRoot, command = "node", spawnSyncImpl = spawnSync } = {}) {
  const probe = spawnSyncImpl(command, ["--version"], { encoding: "utf8" });
  if (probe.error) {
    throw new StewardHttpError(503, `the orchestrator cannot start: '${command}' is not available (${probe.error.code ?? probe.error.message})`);
  }
  const modelsJson = join(repoRoot, ".sandcastle", "models.json");
  if (!existsSync(modelsJson)) {
    throw new StewardHttpError(503, missingModelsMessage(modelsJson));
  }
}
