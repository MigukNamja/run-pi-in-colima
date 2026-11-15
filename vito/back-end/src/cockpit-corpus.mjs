import { existsSync, readFileSync } from "node:fs";
import { join, normalize } from "node:path";

export const COCKPIT_FIXTURE_ALLOWLIST = [
  "GET_v1_projects.json",
  "GET_v1_repo.json",
  "GET_v1_ui-state.json",
  "GET_v1_workspace_ui-state.json",
  "GET_v1_workspace_config.json",
  "GET_v1_skills.json",
  "GET_v1_workflows.json",
  "GET_v1_workflows_nodes.json",
  "GET_v1_workspace_agent-profiles.json",
  "GET_v1_workspace_agent-profiles_fallback-policy.json",
  "GET_v1_launch-key.json",
  "GET_v1_p_workspace_runs.json",
  "GET_v1_workspace_self-update.json",
  "GET_v1_telemetry_consent.json",
  "GET_v1_p_workspace_webhooks_disabled.json",
  "GET_v1_open-targets.json",
  "GET_v1_github_limit_50.json",
  "GET_v1_star-count.json",
  "GET_v1_automations.json",
  "GET_v1_workspace_skills-update.json",
  "GET_v1_workspace_skills-update_projectId_workspace.json",
];

export class CockpitCorpusError extends Error {}

function fixtureIndexByFile(fixturesDir) {
  const indexPath = join(fixturesDir, "index.json");
  let index;
  try {
    index = JSON.parse(readFileSync(indexPath, "utf8"));
  } catch (e) {
    throw new CockpitCorpusError(`the cockpit fixture corpus is unreadable at ${indexPath}: ${e?.message ?? e}`);
  }
  if (!Array.isArray(index.fixtures)) {
    throw new CockpitCorpusError(`${indexPath} carries no fixtures[] array`);
  }
  const byFile = new Map();
  for (const entry of index.fixtures) {
    if (entry && typeof entry.file === "string" && entry.method === "GET" && typeof entry.path === "string") {
      const name = entry.file.replace(/^api\//, "");
      if (!byFile.has(name)) byFile.set(name, entry);
    }
  }
  return { indexPath, byFile };
}

export function loadFixtureTable(fixturesDir, allowlist = COCKPIT_FIXTURE_ALLOWLIST) {
  const { indexPath, byFile } = fixtureIndexByFile(fixturesDir);
  const table = new Map();
  for (const file of allowlist) {
    const entry = byFile.get(file);
    if (!entry) {
      throw new CockpitCorpusError(`allowlisted fixture '${file}' is not a GET row in ${indexPath} — the allowlist and the corpus disagree`);
    }
    const abs = normalize(join(fixturesDir, entry.file));
    if (!abs.startsWith(normalize(fixturesDir)) || !existsSync(abs)) {
      throw new CockpitCorpusError(`${indexPath} names '${entry.file}' but the file is missing under ${fixturesDir}`);
    }
    table.set(`GET ${entry.path}`, { status: entry.status ?? 200, file: entry.file, abs });
  }
  return table;
}
