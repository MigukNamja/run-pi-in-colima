import { useQuery } from '@tanstack/react-query'
import { getRunCommit, getRunCommits, getRunDrafts, getRunHandoff } from './client'
import { queryKeys } from './queries-keys'

/** A run's commit list (Commits tab). Polls while active so new commits appear as the agent
 *  works. A 409 from an unavailable backing directory is a real answer retries can't change. */
export function useRunCommits(id: string | undefined, live = false) {
  return useQuery({
    queryKey: queryKeys.runs.commits(id ?? ''),
    queryFn: ({ signal }) => getRunCommits(id as string, { signal }),
    enabled: Boolean(id),
    retry: false,
    refetchInterval: live ? 5000 : false,
  })
}

/** One of a run's commits, structured like the Changes tab. */
export function useRunCommit(id: string | undefined, sha: string | undefined) {
  return useQuery({
    queryKey: queryKeys.runs.commit(id ?? '', sha ?? ''),
    queryFn: ({ signal }) => getRunCommit(id as string, sha as string, { signal }),
    enabled: Boolean(id) && Boolean(sha),
    retry: false,
  })
}

/** The handoff journal behind the header's Notes panel. `enabled` gates the fetch on the panel
 *  actually being open — notes are read on demand, not on every thread visit. */
export function useRunHandoff(id: string | undefined, enabled = true) {
  return useQuery({
    queryKey: queryKeys.runs.handoff(id ?? ''),
    queryFn: ({ signal }) => getRunHandoff(id as string, { signal }),
    enabled: Boolean(id) && enabled,
  })
}

/**
 * The unsent drafts of one task's editable inputs (#939).
 *
 * `staleTime: Infinity` and no focus refetch, and both are load-bearing rather than tuning: this
 * query seeds inputs the user is typing into, so a background refetch landing mid-sentence would
 * overwrite live text with what the server last heard. The cockpit's own writes update the cache
 * in place (`useDraft`), which is the only thing that ever changes it while a task is open.
 */
export function useRunDrafts(id: string | undefined) {
  return useQuery({
    queryKey: queryKeys.runs.drafts(id ?? ''),
    queryFn: ({ signal }) => getRunDrafts(id as string, { signal }),
    enabled: Boolean(id),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  })
}
