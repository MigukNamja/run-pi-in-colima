import type { ReclaimWorktreesResponse, RemoveWorktreeResponse, WorktreesResponse, SetConfigInput, SetConfigResponse, SetWorkspaceConfigInput, WorkspaceConfigResponse } from '@open-mercato/cezar-api-client'
import { queryScope } from '@open-mercato/cezar-api-client'
import { type ReadOptions } from './errors'
import { init, runPath } from './helpers'
import { cez, unwrap } from './transport'

/** Partial update — absent keys stay untouched; answers the merged config. A `projectsDir`
 *  the server cannot write to comes back as a 400 `ApiError` whose message is the reason,
 *  which is exactly what the Projects pane renders inline (step 4.4). */
export async function putWorkspaceConfig(
  patch: SetWorkspaceConfigInput,
): Promise<WorkspaceConfigResponse> {
  const answer = await unwrap(await cez.api.v1.workspace.config.$put({ json: patch }), '/workspace/config')
  return { ...answer, orgSkillsRepos: answer.orgSkillsRepos ?? [] }
}

/** Set/clear the agents' config knobs — base branch, default runner, system prompt, per-runner
 *  model presets (Settings → Agents, R6 1.5). Merged into the raw config.json server-side so
 *  unrelated user keys survive; `null` clears a knob back to its default. */
export async function putConfig(patch: SetConfigInput): Promise<SetConfigResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].config.$put({
      param: { projectId: queryScope() },
      json: patch,
    }),
    '/config',
  )
}

/** The worktree management panel (#483): every materialized task worktree with disk usage,
 *  retention state, the total, and the current keep-limit. */
export async function getWorktrees(opts?: ReadOptions): Promise<WorktreesResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].worktrees.$get(
      { param: { projectId: queryScope() } },
      init(opts),
    ),
    '/worktrees',
  )
}

/** "Reclaim now": force the retention enforcer to reclaim over-limit finished worktrees
 *  (directory only — branch kept). Returns the reclaimed run ids. Always 200. */
export async function reclaimWorktrees(): Promise<ReclaimWorktreesResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].worktrees.reclaim.$post({
      param: { projectId: queryScope() },
      json: {},
    }),
    '/worktrees/reclaim',
  )
}

/** Per-row "Delete" in the worktrees panel: reclaim one run's worktree AND its branch
 *  (the existing spec-006 route). 409 while the run is active. */
export async function removeRunWorktree(id: string): Promise<RemoveWorktreeResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id']['remove-worktree'].$post({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
    }),
    runPath(id, '/remove-worktree'),
  )
}
