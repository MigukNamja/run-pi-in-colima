import { hashKey, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { getSkillsUpdate, getStarCount, getTelemetryConsent, checkSkillsUpdate, applySkillsUpdate } from './client'
import { workspaceQueryKeys } from './queries-workspace-keys'

/** How old the count may get before the next re-read — matches the server's `STAR_CACHE_TTL_MS`. */
export const STAR_COUNT_REFRESH_MS = 15 * 60_000

/**
 * cezar's own star count, for the sidebar's ⭐ ask. No timer of its own: once the count is
 * fifteen minutes old, it is re-read only when some other query finishes a fetch, so a cockpit
 * making no requests asks for nothing. No retry: the server answers `{ available: false }` for
 * every failure, and the next piggybacked read is the retry.
 */
export function useStarCount(enabled = true) {
  const queryClient = useQueryClient()
  useEffect(() => {
    if (!enabled) return
    return queryClient.getQueryCache().subscribe((event) => {
      if (event.type !== 'updated' || event.action.type !== 'success' || event.action.manual) return
      if (event.query.queryHash === starCountQueryHash) return
      void queryClient.prefetchQuery(starCountQueryOptions)
    })
  }, [enabled, queryClient])
  return useQuery({ ...starCountQueryOptions, enabled, refetchOnMount: false })
}

const starCountQueryOptions = {
  queryKey: workspaceQueryKeys.starCount,
  queryFn: ({ signal }: { signal: AbortSignal }) => getStarCount({ signal }),
  staleTime: STAR_COUNT_REFRESH_MS,
  retry: false,
} as const
const starCountQueryHash = hashKey(workspaceQueryKeys.starCount)

/** The opt-in telemetry answer. Read by the consent bar and Settings → Privacy; both write
 *  through `putTelemetryConsent` and set this cache from the answer. */
export function useTelemetryConsent() {
  return useQuery({
    queryKey: workspaceQueryKeys.telemetryConsent,
    queryFn: ({ signal }) => getTelemetryConsent({ signal }),
    staleTime: Infinity,
    retry: false,
  })
}

/** Idle reads a skills snapshot gets before its poll stands down — five minutes at the cadence
 *  below, enough to cover a check queued behind a handful of others. */
const SKILLS_UPDATE_IDLE_READ_LIMIT = 6

export function useSkillsUpdate(projectId: string, enabled = true) {
  return useQuery({
    queryKey: workspaceQueryKeys.skillsUpdate(projectId),
    queryFn: ({ signal }) => getSkillsUpdate(projectId, { signal }),
    enabled,
    refetchInterval: (query) => {
      const status = query.state.data?.status
      if (status === undefined || status === 'checking' || status === 'updating') return 60_000
      if (status !== 'idle') return false
      return query.state.dataUpdateCount < SKILLS_UPDATE_IDLE_READ_LIMIT ? 60_000 : false
    },
  })
}

export function useCheckSkillsUpdate(projectId: string) {
  const queryClient = useQueryClient()
  const key = workspaceQueryKeys.skillsUpdate(projectId)
  return useMutation({
    mutationFn: () => checkSkillsUpdate(projectId),
    onSuccess: (state) => queryClient.setQueryData(key, state),
  })
}

export function useApplySkillsUpdate(projectId: string) {
  const queryClient = useQueryClient()
  const key = workspaceQueryKeys.skillsUpdate(projectId)
  return useMutation({ mutationFn: () => applySkillsUpdate(projectId), onSuccess: (state) => queryClient.setQueryData(key, state) })
}
