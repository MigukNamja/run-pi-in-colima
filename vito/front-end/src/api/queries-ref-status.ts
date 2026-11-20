import { useQueries } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo } from 'react'
import { getGithubRefStatus } from './client'
import { type GithubRefStatusData, type ReferenceStatus } from '@open-mercato/cezar-api-client'
import { queryKeys } from './queries-keys'
import { cappedNumbers, type ReferenceStatusRequest, type ReferenceStatusEntry, type ReferenceStatusLookup } from './queries-ref-status-types'
import { rememberedStatuses, rememberStatus, rememberedConflicts, rememberConflict } from './queries-ref-status-store'
import { refStatusRecheckAfter, refStatusKey } from './queries-ref-status-helpers'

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
    const byProject = new Map<string, { prs: Set<number>; issues: Set<number> }>()
    for (const ref of refs) {
      const bucket = byProject.get(ref.projectId) ?? { prs: new Set<number>(), issues: new Set<number>() }
      bucket[ref.kind === 'PR' ? 'prs' : 'issues'].add(ref.number)
      byProject.set(ref.projectId, bucket)
    }
    return [...byProject.entries()].map(([projectId, bucket]) => ({
      projectId,
      prs: cappedNumbers(bucket.prs),
      issues: cappedNumbers(bucket.issues),
    }))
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
    const learned: Array<{ key: string; status: ReferenceStatus; conflicting: boolean | undefined }> = []
    results.forEach((result, index) => {
      const group = groups[index]
      if (!group) return
      const asked: ReferenceStatusRequest[] = [
        ...group.prs.map((number) => ({ projectId: group.projectId, kind: 'PR' as const, number })),
        ...group.issues.map((number) => ({ projectId: group.projectId, kind: 'Issue' as const, number })),
      ]
      const data = result.data
      for (const ref of asked) {
        const key = refStatusKey(ref)
        const remembered = rememberedStatuses.get(key)
        const rememberedConflict = rememberedConflicts.has(key) ? true : undefined
        if (data?.available) {
          const status = data.prs[ref.number] ?? data.issues[ref.number]
          if (status) {
            const conflicting = data.conflicts ? data.conflicts.includes(ref.number) : undefined
            learned.push({ key, status, conflicting })
            map.set(key, {
              state: 'ready',
              status,
              ...((conflicting ?? rememberedConflict) ? { conflicting: true } : {}),
            })
          } else {
            map.set(key, { state: 'unknown', ...(remembered ? { status: remembered } : {}) })
          }
        } else if (data) {
          map.set(key, {
            state: 'unavailable',
            reason: data.reason,
            ...(remembered ? { status: remembered } : {}),
            ...(rememberedConflict ? { conflicting: true } : {}),
          })
        } else if (result.isError) {
          map.set(key, {
            state: 'unavailable',
            reason: result.error instanceof Error ? result.error.message : undefined,
            ...(remembered ? { status: remembered } : {}),
            ...(rememberedConflict ? { conflicting: true } : {}),
          })
        } else {
          map.set(key, {
            state: 'loading',
            ...(remembered ? { status: remembered } : {}),
            ...(rememberedConflict ? { conflicting: true } : {}),
          })
        }
      }
    })
    return { byRef: map, learned }
  }, [groups, results.map((result) => `${result.dataUpdatedAt}:${result.status}`).join(',')])

  useEffect(() => {
    for (const { key, status, conflicting } of learned) {
      rememberStatus(key, status)
      if (conflicting !== undefined) rememberConflict(key, conflicting)
    }
  }, [learned])

  return useCallback(
    (ref: ReferenceStatusRequest): ReferenceStatusEntry => {
      const key = refStatusKey(ref)
      const current = byRef.get(key)
      if (current) return current
      const remembered = rememberedStatuses.get(key)
      return {
        state: 'idle',
        ...(remembered ? { status: remembered } : {}),
        ...(rememberedConflicts.has(key) ? { conflicting: true } : {}),
      }
    },
    [byRef],
  )
}
