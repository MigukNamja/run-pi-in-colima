import type { PlanResponse, RepoBranchResponse, RepoSync, RepoSyncActionResponse } from '@open-mercato/cezar-api-client'
import { queryScope } from '@open-mercato/cezar-api-client'
import { type ReadOptions } from './errors'
import { init } from './helpers'
import { cez, unwrap } from './transport'

/** Repo-view branch action (R5): switch to an existing branch, or create one (from `from` or
 *  HEAD) and switch. Invalid names, unknown start points and dirty-tree checkout conflicts
 *  all come back as 409 whose ApiError carries git's own reason. */
export async function createRepoBranch(input: { name: string; from?: string }): Promise<RepoBranchResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].repo.branch.$post({
      param: { projectId: queryScope() },
      json: input,
    }),
    '/repo/branch',
  )
}

/** The main checkout against its remote (Source-Control view): offline, as last fetched. */
export async function getRepoSync(opts?: ReadOptions): Promise<RepoSync> {
  return unwrap(
    await cez.api.v1.p[':projectId'].repo.sync.$get({ param: { projectId: queryScope() } }, init(opts)),
    '/repo/sync',
  )
}

export type RepoSyncAction = 'fetch' | 'pull' | 'push' | 'sync'

/** Fetch / pull (fast-forward only) / push / sync the main checkout. A diverged branch, no
 *  upstream or an auth failure is a 409 whose ApiError carries git's own reason. */
export async function runRepoSyncAction(action: RepoSyncAction): Promise<RepoSyncActionResponse> {
  const param = { param: { projectId: queryScope() } }
  const repo = cez.api.v1.p[':projectId'].repo
  const res =
    action === 'fetch'
      ? await repo.fetch.$post(param)
      : action === 'pull'
        ? await repo.pull.$post(param)
        : action === 'push'
          ? await repo.push.$post(param)
          : await repo.sync.$post(param)
  return unwrap(res, `/repo/${action}`)
}

/** Chain-from-prompt: the planner proposes 1–5 steps for the task. Degraded answers come back
 *  as a one-step plan with `fallback: true`, never as an error — only transport/validation fail. */
export async function postPlan(task: string): Promise<PlanResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].plan.$post({
      param: { projectId: queryScope() },
      json: { task },
    }),
    '/plan',
  )
}
