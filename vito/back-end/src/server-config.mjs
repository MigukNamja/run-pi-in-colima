import { join, resolve } from "node:path";
import { budgetFromEnv } from "./supervisor-budget.mjs";

export function stewardConfig(options = {}) {
  const repoRoot = options.repoRoot ?? resolve(import.meta.dirname, "..", "..", "..");
  const fallback = (key, value) => options[key] ?? value;
  return {
    repoRoot,
    runsDir: fallback("runsDir", join(repoRoot, "vito", "orchestrator", ".runs")),
    spawnOnePath: fallback("spawnOnePath", join(repoRoot, "vito", "back-end", "src", "runner", "run-one.mjs")),
    modelsStorePath: fallback("modelsStorePath", join(repoRoot, ".sandcastle", "models.json")),
    fixturesDir: fallback("fixturesDir", join(repoRoot, "vito", "front-end", "server", "fixtures")),
    unmatchedLog: fallback("unmatchedLog", process.env.VITO_STEWARD_UNMATCHED_LOG ?? null),
    stepRunner: options.stepRunner ?? (options.spawnOnePath === undefined && process.env.VITO_STEP_RUNNER !== "off"),
    stepImage: fallback("stepImage", process.env.VITO_STEP_IMAGE ?? undefined),
    managersEnabled: options.managersEnabled ?? process.env.VITO_MANAGERS !== "off",
    landGate: options.landGate ?? null,
    runBudgetMs: fallback("runBudgetMs", budgetFromEnv()),
    host: fallback("host", "127.0.0.1"),
    port: fallback("port", Number(process.env.VITO_STEWARD_PORT ?? 4400)),
    ssePollMs: fallback("ssePollMs", 400),
    sseHeartbeatMs: fallback("sseHeartbeatMs", 15000),
    bodyLimitChars: fallback("bodyLimitChars", 64 * 1024),
  };
}
