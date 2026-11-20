import { useQuery } from '@tanstack/react-query'
import { getGithubComments, getGithubPrChanges } from './client'
import { queryKeys } from './queries-keys'

/** The comment thread for one issue/PR (`/api/github/comments/…`, #499). Fetched only while a
 *  detail view is mounted (`enabled`); `staleTime` aligns with the 60 s server cache so switching
 *  back to an item doesn't re-hit gh. */
export function useGithubComments(kind: 'issue' | 'pr', number: number, enabled = true) {
  return useQuery({
    queryKey: queryKeys.githubComments(kind, number),
    queryFn: ({ signal }) => getGithubComments(kind, number, {}, { signal }),
    enabled,
    staleTime: 60_000,
  })
}

export function useGithubPrChanges(number: number | undefined) {
  return useQuery({
    queryKey: ['github', 'pr-changes', number ?? 0],
    queryFn: ({ signal }) => getGithubPrChanges(number as number, {}, { signal }),
    enabled: number !== undefined,
    staleTime: 60_000,
    retry: false,
  })
}
