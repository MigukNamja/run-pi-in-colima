import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import { getTrackerAssociation, getTrackerConnection, getProjectSecrets, getWorkspaceSecrets, getE2eStatus, getTrackerCandidates, getTrackerItem, getTrackerItems, searchTrackerItems } from './client'
import { queryScope, type TrackerAssociation, type TrackerItemsResponse, type TrackerKind } from '@open-mercato/cezar-api-client'
import { queryKeys } from './queries-keys'
import { workspaceQueryKeys } from './queries-workspace-keys'

export const TRACKER_STALE_TIME = 60_000

export function useProjectSecrets() {
  return useQuery({ queryKey: queryKeys.secrets.list(), queryFn: ({ signal }) => getProjectSecrets({ signal }) })
}
/** The user's own secrets (spec 2026-10-10-project-secrets-vault-options). Not scope-led: one machine, one set. */
export function useWorkspaceSecrets() {
  return useQuery({ queryKey: workspaceQueryKeys.secrets, queryFn: ({ signal }) => getWorkspaceSecrets({ signal }) })
}

/** `GET /e2e` (spec 2026-10-10-e2e-one-click-setup). The setup run's live status comes from
 *  `useRun`, which the global event stream keeps current — no poll here. */
export function useE2eStatus() {
  return useQuery({ queryKey: queryKeys.e2e.status(), queryFn: ({ signal }) => getE2eStatus({ signal }) })
}

export function useTrackerConnection() {
  return useQuery({ queryKey: queryKeys.tracker.connection(), queryFn: ({ signal }) => getTrackerConnection({ signal }) })
}

export function useTrackerAssociation() {
  return useQuery({
    queryKey: queryKeys.tracker.association(),
    queryFn: ({ signal }) => getTrackerAssociation({ signal }),
  })
}

export function useTrackerCandidates(kind: TrackerKind, query: string, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: queryKeys.tracker.candidates(kind, query),
    staleTime: TRACKER_STALE_TIME,
    queryFn: ({ pageParam, signal }) =>
      getTrackerCandidates(kind, {
        q: query.trim() || undefined,
        cursor: pageParam,
        limit: 50,
      }, { signal }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.available && page.truncated ? page.nextCursor : undefined,
    enabled,
  })
}

/** Keep tracker failure metadata when a refresh rejects without replacing cached pages. */
export class TrackerRefreshError extends Error {
  constructor(readonly failure: Extract<TrackerItemsResponse, { available: false }>) {
    super(failure.reason)
    this.name = 'TrackerRefreshError'
  }
}

export function useTrackerItems(
  association: TrackerAssociation | null | undefined,
  params: { state: 'active' | 'all'; labels: readonly string[]; query: string },
  enabled = true,
) {
  const query = params.query.trim()
  const queryClient = useQueryClient()
  const queryKey = association
    ? queryKeys.tracker.items(association, { ...params, query })
    : ['tracker', queryScope(), 'items', 'unassociated']
  const result = useInfiniteQuery({
    queryKey,
    staleTime: Infinity,
    queryFn: ({ pageParam, signal }) => query
      ? searchTrackerItems(query, { association: association ?? undefined, cursor: pageParam, limit: 50, state: params.state, labels: params.labels, refresh: true }, { signal })
      : getTrackerItems({ association: association ?? undefined, cursor: pageParam, limit: 50, state: params.state, labels: params.labels, refresh: false }, { signal }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.available && page.truncated ? page.nextCursor : undefined,
    enabled: association != null && enabled,
  })
  return {
    ...result,
    queryKey,
    restart: async () => {
      await queryClient.cancelQueries({ queryKey, exact: true })
      try {
        await queryClient.fetchInfiniteQuery({
          queryKey,
          initialPageParam: undefined as string | undefined,
          pages: 1,
          getNextPageParam: (page: TrackerItemsResponse) => page.available && page.truncated ? page.nextCursor : undefined,
          staleTime: 0,
          retry: false,
          queryFn: async ({ signal }) => {
            const browse = { association: association ?? undefined, limit: 50, state: params.state, labels: params.labels, refresh: true }
            const page = query
              ? await searchTrackerItems(query, browse, { signal })
              : await getTrackerItems(browse, { signal })
            if (!page.available) throw new TrackerRefreshError(page)
            return page
          },
        })
      } catch {
      }
    },
  }
}

export function useTrackerItem(association: TrackerAssociation | null | undefined, id: string | undefined) {
  return useQuery({
    staleTime: TRACKER_STALE_TIME,
    queryKey: association && id
      ? queryKeys.tracker.detail(association, id)
      : ['tracker', queryScope(), 'detail', 'disabled'],
    queryFn: ({ signal }) => getTrackerItem(id as string, { signal, association: association ?? undefined }),
    enabled: association != null && id != null && id !== '',
  })
}
