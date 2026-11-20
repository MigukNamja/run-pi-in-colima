import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { getRepo, getRepoChanges, getRepoCommit, getRepoFile, getRepoTree, getRepoSync, runRepoSyncAction, type RepoSyncAction } from './client'
import { queryKeys } from './queries-keys'

export function useRepo() {
  return useQuery({
    queryKey: queryKeys.repo,
    queryFn: ({ signal }) => getRepo({ signal }),
  })
}

/** The main checkout's sync state (spec 2026-10-19-repo-git-sync). Offline on the server, so
 *  refetching on focus is cheap — it catches a commit or `git pull` made in a terminal. */
export function useRepoSync() {
  return useQuery({
    queryKey: queryKeys.repoSync,
    queryFn: ({ signal }) => getRepoSync({ signal }),
    refetchOnWindowFocus: true,
  })
}

/** Fetch / pull / push / sync. The answer carries the fresh status; a pull also moved HEAD, so
 *  the log, diff and tree under `repo` are refetched too. */
export function useRepoSyncAction() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (action: RepoSyncAction) => runRepoSyncAction(action),
    onSuccess: (result) => {
      queryClient.setQueryData(queryKeys.repoSync, result.sync)
      void queryClient.invalidateQueries({
        queryKey: queryKeys.repo,
        predicate: (q) => q.queryKey[2] !== 'sync',
      })
    },
  })
}

/** The main working tree's structured diff behind the repo view's Changes section (R5 1.7).
 *  Same 409 stance as `useRunChanges`: "not a git repository" is an answer, not a hiccup. */
export function useRepoChanges() {
  return useQuery({
    queryKey: queryKeys.repoChanges,
    queryFn: ({ signal }) => getRepoChanges({ signal }),
    retry: false,
  })
}

/**
 * The repository's path index behind the Git tab's Files sub-tab (#1279). Same 409 stance as the
 * rest of the family: "not a git repository" is an answer, not a hiccup. One read per visit feeds
 * both the tree and the filter.
 *
 * `/repo/*` is deliberately NOT on the SSE stream, so there is no invalidation to ride and the
 * query-client doctrine's "the stream says when something changed" does not cover it. This is the
 * same hole `useRunChanges` opted out of, for the same reason and with the same two knobs: the data
 * is a working tree an agent is actively editing, so coming back to the tab must re-read it rather
 * than serve a snapshot from before the agent ran. `refetchOnWindowFocus` alone would not do it —
 * the shared 5-minute `staleTime` would swallow the refetch — which is why `staleTime: 0` is here
 * too. No polling: this fires on focus, not on a schedule.
 */
export function useRepoTree() {
  return useQuery({
    queryKey: queryKeys.repoTree,
    queryFn: ({ signal }) => getRepoTree({ signal }),
    retry: false,
    refetchOnWindowFocus: true,
    staleTime: 0,
  })
}

/** One repository file for the Files sub-tab's viewer. `path` is `undefined` while nothing is
 *  selected. A 409 ("path is not in the repository index: …", "symlinks are not served: …") is the
 *  server's answer, so retries are off; cached per path, making re-selection free. Same freshness
 *  override as `useRepoTree` — the pane must not keep showing bytes an agent has since rewritten. */
export function useRepoFile(path: string | undefined) {
  return useQuery({
    queryKey: queryKeys.repoFile(path ?? ''),
    queryFn: ({ signal }) => getRepoFile(path as string, { signal }),
    enabled: path !== undefined && path !== '',
    retry: false,
    refetchOnWindowFocus: true,
    staleTime: 0,
  })
}

/** One commit's structured diff (R5 repo view). A 409 ("unknown commit") is an answer retries
 *  cannot change. Cached per sha — commit history is immutable, so revisits are free. */
export function useRepoCommit(sha: string | undefined) {
  return useQuery({
    queryKey: queryKeys.repoCommit(sha ?? ''),
    queryFn: ({ signal }) => getRepoCommit(sha as string, { signal }),
    enabled: Boolean(sha),
    retry: false,
  })
}
