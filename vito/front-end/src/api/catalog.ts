import type { AgentConfigFileContent, AgentConfigListing, ConfigResponse, RepoResponse, SetAgentConfigInput, ImportableSkill, Skill, TodoItem, UiState, WorkflowsResponse } from '@open-mercato/cezar-api-client'
import { queryScope } from '@open-mercato/cezar-api-client'
import { type ReadOptions } from './errors'
import { init } from './helpers'
import { cez, unwrap } from './transport'

export async function getUiState(opts?: ReadOptions): Promise<UiState> {
  return unwrap(
    await cez.api.v1.p[':projectId']['ui-state'].$get(
      { param: { projectId: queryScope() } },
      init(opts),
    ),
    '/ui-state',
  )
}

export async function getWorkflows(opts?: ReadOptions): Promise<WorkflowsResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].workflows.$get(
      { param: { projectId: queryScope() } },
      init(opts),
    ),
    '/workflows',
  )
}

export async function getSkills(opts?: ReadOptions): Promise<Skill[]> {
  return unwrap(
    await cez.api.v1.p[':projectId'].skills.$get(
      { param: { projectId: queryScope() }, query: {} },
      init(opts),
    ),
    '/skills',
  )
}

/** Wait for the server's already-started team-skill load. Used only after the fast catalog
 * read has rendered, so a cold clone never delays opening a skill picker. */
export async function getSkillsWhenReady(opts?: ReadOptions): Promise<Skill[]> {
  return unwrap(
    await cez.api.v1.p[':projectId'].skills.$get(
      { param: { projectId: queryScope() }, query: { wait: '1' } },
      init(opts),
    ),
    '/skills',
  )
}

/** Refresh the team skills repos (spec 005: clone/fetch, degrade quietly offline) and answer
 *  the merged catalog — the Settings → Skills "Refresh" button. */
export async function refreshSkills(): Promise<Skill[]> {
  return unwrap(
    await cez.api.v1.p[':projectId'].skills.refresh.$post({ param: { projectId: queryScope() } }),
    '/skills/refresh',
  )
}

/** Full definitions from the default (vendor) repo — every skill the catalog can preview,
 *  regardless of enabled state. Empty once a repo configures its own `skillsRepos`. */
export async function getImportableSkills(opts?: ReadOptions): Promise<ImportableSkill[]> {
  return unwrap(
    await cez.api.v1.p[':projectId'].skills.importable.$get(
      { param: { projectId: queryScope() }, query: {} },
      init(opts),
    ),
    '/skills/importable',
  )
}

/** Wait for the server's already-started team-skill load before listing importable skills —
 *  the same cold-cache convergence as `getSkillsWhenReady`, off the panel's first render. */
export async function getImportableSkillsWhenReady(opts?: ReadOptions): Promise<ImportableSkill[]> {
  return unwrap(
    await cez.api.v1.p[':projectId'].skills.importable.$get(
      { param: { projectId: queryScope() }, query: { wait: '1' } },
      init(opts),
    ),
    '/skills/importable',
  )
}

export async function getTodos(opts?: ReadOptions): Promise<TodoItem[]> {
  return unwrap(
    await cez.api.v1.p[':projectId'].todos.$get({ param: { projectId: queryScope() } }, init(opts)),
    '/todos',
  )
}

export async function getRepo(opts?: ReadOptions): Promise<RepoResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].repo.$get({ param: { projectId: queryScope() } }, init(opts)),
    '/repo',
  )
}

/** The Settings → Agents knobs in one read (`GET /api/config`, additive R6 route). */
export async function getConfig(opts?: ReadOptions): Promise<ConfigResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].config.$get({ param: { projectId: queryScope() } }, init(opts)),
    '/config',
  )
}

/** The selected project's agent-owned config catalog and current file state. */
export async function getAgentConfig(opts: ReadOptions = {}): Promise<AgentConfigListing> {
  return unwrap(
    await cez.api.v1.p[':projectId']['agent-config'].$get(
      { param: { projectId: queryScope() } },
      init(opts),
    ),
    '/agent-config',
  )
}

/** One selected-project config file's raw contents and optimistic version. */
export async function getAgentConfigFile(
  id: string,
  opts: ReadOptions = {},
): Promise<AgentConfigFileContent> {
  return unwrap(
    await cez.api.v1.p[':projectId']['agent-config'][':id'].$get(
      { param: { projectId: queryScope(), id: encodeURIComponent(id) } },
      init(opts),
    ),
    `/agent-config/${encodeURIComponent(id)}`,
  )
}

/** Save inside the selected project scope; send() adds /api/p/:projectId. */
export async function putAgentConfigFile(
  id: string,
  body: SetAgentConfigInput,
): Promise<AgentConfigFileContent> {
  return unwrap(
    await cez.api.v1.p[':projectId']['agent-config'][':id'].$put({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
      json: body,
    }),
    `/agent-config/${encodeURIComponent(id)}`,
  )
}
