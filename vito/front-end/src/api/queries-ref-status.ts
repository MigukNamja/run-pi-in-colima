import { useQueries } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo } from 'react'
import { getGithubRefStatus } from './client'
import { type GithubRefStatusData } from '@open-mercato/cezar-api-client'
import { queryKeys } from './queries-keys'
import { type ReferenceStatusRequest, type ReferenceStatusEntry, type ReferenceStatusLookup } from './queries-ref-status-types'
import { rememberedStatuses, rememberStatus, rememberedConflicts, rememberConflict, rememberedKinds, rememberKind } from './queries-ref-status-store'
import { refStatusRecheckAfter, refStatusKey } from './queries-ref-status-helpers'
import { askedRefs, groupReferences, resolveEntry, type LearnedStatus } from './queries-ref-status-entry'

/**
 * Status for every PR/issue chip a surface is painting, in as few requests as there are projects
 * on screen.
 *
 * The grouping is the point: a task table's references are spread across projects and kinds, and
 * the route is project-scoped, so this collects them into one request per project (both kinds in
 * the same request) rather than one per chip. The caller passes whatever it has and reads back a
 * lookup — no surface has to know about batching, caps, or which project a row came from.
 *
 * `staleTime` matches the server's 60 s cache: re-rendering, re-sorting or paging back to the
 * same window costs nothing. Nothing polls — a status changes on GitHub, not in the run stream,
 * so it refreshes when the query is remounted or invalidated, exactly like the checks glyphs.
 */
export function useReferenceStatuses(
  refs: readonly ReferenceStatusRequest[],
  enabled = true,
): ReferenceStatusLookup {
  const signature = refs
    .map(refStatusKey)
    .sort()
    .join('|')
  const groups = useMemo(() => {
    return groupReferences(refs)
  }, [signature])

  const results = useQueries({
    queries: groups.map((group) => ({
      queryKey: queryKeys.githubRefStatus(group.projectId, group.prs, group.issues),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        getGithubRefStatus(group.projectId, { prs: group.prs, issues: group.issues }, { signal }),
      enabled: enabled && group.prs.length + group.issues.length > 0,
      staleTime: (query: { state: { data?: GithubRefStatusData } }) =>
        refStatusRecheckAfter(query.state.data) ?? Infinity,
      refetchInterval: (query: { state: { data?: GithubRefStatusData } }) =>
        refStatusRecheckAfter(query.state.data) ?? false,
      refetchOnWindowFocus: true,
    })),
  })

  const { byRef, learned } = useMemo(() => {
    const map = new Map<string, ReferenceStatusEntry>()
    const learned: LearnedStatus[] = []
    results.forEach((result, index) => {
      const group = groups[index]
      if (!group) return
      for (const ref of askedRefs(group)) {
        const key = refStatusKey(ref)
        map.set(key, resolveEntry(ref, key, result, learned))
      }
    })
    return { byRef: map, learned }
  }, [groups, results.map((result) => `${result.dataUpdatedAt}:${result.status}`).join(',')])

  useEffect(() => {
    for (const { key, status, conflicting, kind } of learned) {
      rememberStatus(key, status)
      rememberKind(key, kind)
      if (conflicting !== undefined) rememberConflict(key, conflicting)
    }
  }, [learned])

  return useCallback(
    (ref: ReferenceStatusRequest): ReferenceStatusEntry => {
      const key = refStatusKey(ref)
      const current = byRef.get(key)
      if (current) return current
      const remembered = rememberedStatuses.get(key)
      const kind = rememberedKinds.get(key)
      return {
        state: 'idle',
        ...(remembered ? { status: remembered } : {}),
        ...(rememberedConflicts.has(key) ? { conflicting: true } : {}),
        ...(kind ? { kind } : {}),
      }
    },
    [byRef],
  )
}
