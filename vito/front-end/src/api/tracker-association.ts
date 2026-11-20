import { trackerReadScope } from '@open-mercato/cezar-api-client'
import type { TrackerAssociation, TrackerAssociationInput, TrackerAssociationResponse, TrackerAssociationSavedResponse, TrackerCandidatesResponse, TrackerClearedResponse, TrackerItemResponse, TrackerItemsResponse, TrackerKind } from '@open-mercato/cezar-api-client'
import { queryScope } from '@open-mercato/cezar-api-client'
import { type ReadOptions } from './errors'
import { init } from './helpers'
import { cez, unwrap } from './transport'

export async function getTrackerAssociation(opts?: ReadOptions): Promise<TrackerAssociationResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].tracker.association.$get(
      { param: { projectId: queryScope() } },
      init(opts),
    ),
    '/tracker/association',
  )
}

export async function getTrackerCandidates(
  kind: TrackerKind,
  params: { q?: string; cursor?: string; limit?: number } = {},
  opts?: ReadOptions,
): Promise<TrackerCandidatesResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].tracker.candidates.$get(
      { param: { projectId: queryScope() }, query: { kind, q: params.q, cursor: params.cursor, limit: params.limit === undefined ? undefined : String(params.limit) } },
      init(opts),
    ),
    '/tracker/candidates',
  )
}

export async function saveTrackerAssociation(
  input: TrackerAssociationInput,
): Promise<TrackerAssociationSavedResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].tracker.association.$put({
      param: { projectId: queryScope() },
      json: input,
    }),
    '/tracker/association',
  )
}

export async function clearTrackerAssociation(): Promise<TrackerClearedResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].tracker.association.$delete({
      param: { projectId: queryScope() },
    }),
    '/tracker/association',
  )
}

export type TrackerBrowseParams = {
  association?: TrackerAssociation
  cursor?: string
  limit?: number
  refresh?: boolean
  state?: 'active' | 'all'
  labels?: readonly string[]
}

function trackerBrowseQuery(params: TrackerBrowseParams) {
  return {
    expectedScope: params.association ? trackerReadScope(params.association) : undefined,
    cursor: params.cursor,
    limit: params.limit === undefined ? undefined : String(params.limit),
    refresh: params.refresh ? ('1' as const) : undefined,
    state: params.state,
    labels: params.labels?.length ? JSON.stringify(params.labels) : undefined,
  }
}

export async function getTrackerItems(
  params: TrackerBrowseParams = {},
  opts?: ReadOptions,
): Promise<TrackerItemsResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].tracker.$get(
      { param: { projectId: queryScope() }, query: trackerBrowseQuery(params) },
      init(opts),
    ),
    '/tracker',
  )
}

export async function searchTrackerItems(
  q: string,
  params: TrackerBrowseParams = {},
  opts?: ReadOptions,
): Promise<TrackerItemsResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].tracker.search.$get(
      { param: { projectId: queryScope() }, query: { ...trackerBrowseQuery(params), q } },
      init(opts),
    ),
    '/tracker/search',
  )
}

export async function getTrackerItem(id: string, opts?: ReadOptions & { association?: TrackerAssociation }): Promise<TrackerItemResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].tracker[':id'].$get(
      { param: { projectId: queryScope(), id: encodeURIComponent(id) }, query: { expectedScope: opts?.association ? trackerReadScope(opts.association) : undefined } },
      init(opts),
    ),
    `/tracker/${encodeURIComponent(id)}`,
  )
}
