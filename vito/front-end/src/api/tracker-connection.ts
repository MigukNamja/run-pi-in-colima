import type { TrackerAutomationOptions } from '@open-mercato/cezar-api-client'
import type { GithubData, TrackerClearedResponse, TrackerCredentials, TrackerConnectionResponse } from '@open-mercato/cezar-api-client'
import { queryScope } from '@open-mercato/cezar-api-client'
import { type ReadOptions } from './errors'
import { init } from './helpers'
import { cez, unwrap } from './transport'

/** Issues + PRs via the logged-in `gh`. Degrades to `{ available: false, reason }` server-side —
 *  an unreachable forge is a hint in the tab, not an ApiError. */
export async function getGithub(
  params: { limit?: number; refresh?: boolean; issuesCursor?: string; prsCursor?: string; issuesDone?: boolean; prsDone?: boolean } = {},
  opts?: ReadOptions,
): Promise<GithubData> {
  return unwrap(
    await cez.api.v1.p[':projectId'].github.$get(
      {
        param: { projectId: queryScope() },
        query: {
          limit: params.limit === undefined ? undefined : String(params.limit),
          refresh: params.refresh ? '1' : undefined,
          issuesCursor: params.issuesCursor,
          prsCursor: params.prsCursor,
          issuesDone: params.issuesDone ? '1' : undefined,
          prsDone: params.prsDone ? '1' : undefined,
        },
      },
      init(opts),
    ),
    '/github',
  )
}

export async function getTrackerAutomationOptions(query: { search?: string; cursor?: string } = {}, opts?: ReadOptions): Promise<TrackerAutomationOptions> {
  return unwrap(await cez.api.v1.p[':projectId'].tracker['automation-options'].$get(
    { param: { projectId: queryScope() }, query }, init(opts)), '/tracker/automation-options')
}

export async function getTrackerConnection(opts?: ReadOptions): Promise<TrackerConnectionResponse> {
  return unwrap(await cez.api.v1.p[':projectId'].tracker.connection.$get(
    { param: { projectId: queryScope() } }, init(opts)), '/tracker/connection')
}

export async function saveTrackerConnection(input: TrackerCredentials): Promise<TrackerConnectionResponse> {
  return unwrap(await cez.api.v1.p[':projectId'].tracker.connection.$put(
    { param: { projectId: queryScope() }, json: input }), '/tracker/connection')
}

export async function removeTrackerConnection(): Promise<TrackerClearedResponse> {
  return unwrap(await cez.api.v1.p[':projectId'].tracker.connection.$delete(
    { param: { projectId: queryScope() } }), '/tracker/connection')
}
