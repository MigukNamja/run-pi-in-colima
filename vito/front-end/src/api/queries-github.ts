import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { getGithub, getGithubChecks, getGithubSearch } from './client'
import { queryKeys } from './queries-keys'

/** Issues + PRs through the forge (`/api/github`). `enabled` exists for the GitHub tab's
 *  legacy two-shot load: the background everything-open fetch (limit 1000) waits until the
 *  fast default batch has proven the forge reachable — no point paying the big `gh` call
 *  twice just to learn "unavailable" twice. */
export function useGithub(params: { limit?: number } = {}, enabled = true) {
  return useQuery({
    queryKey: queryKeys.github(params),
    queryFn: ({ signal }) => getGithub({ limit: params.limit }, { signal }),
    enabled,
  })
}

/** Cursor-paged GitHub list. Both cursors advance together because the server asks GitHub for
 * one issue page and one PR page per round trip. React Query retains earlier pages when a later
 * page is appended, so loading more never refetches rows already on screen. */
export function useGithubInfinite(limit = 50, enabled = true) {
  return useInfiniteQuery({
    queryKey: queryKeys.githubPages(limit),
    queryFn: ({ pageParam, signal }) =>
      getGithub({ limit, ...pageParam }, { signal }),
    initialPageParam: {
      issuesCursor: undefined as string | undefined,
      prsCursor: undefined as string | undefined,
      issuesDone: false,
      prsDone: false,
    },
    getNextPageParam: (last) => {
      const issuesCursor = last.issuesNextCursor ?? undefined
      const prsCursor = last.prsNextCursor ?? undefined
      return issuesCursor || prsCursor
        ? { issuesCursor, prsCursor, issuesDone: !issuesCursor, prsDone: !prsCursor }
        : undefined
    },
    enabled,
    staleTime: 60_000,
  })
}

/** Lazy PR checks glyphs (`/api/github/checks`, #664). The list call no longer ships
 *  `statusCheckRollup`, so the PR row's checks glyph is hydrated here for the on-screen rows only.
 *  `enabled` gates it to the PR view with a non-empty window; `staleTime` matches the 60 s server
 *  cache so re-visiting the same window doesn't re-hit gh. Degrade is silent — an unavailable
 *  payload just leaves rows without a glyph. */
export function useGithubChecks(prNumbers: number[], enabled = true) {
  return useQuery({
    queryKey: queryKeys.githubChecks(prNumbers),
    queryFn: ({ signal }) => getGithubChecks(prNumbers, { signal }),
    enabled: enabled && prNumbers.length > 0,
    staleTime: 60_000,
  })
}

/** Cross-state search (`/api/github/search`, #730). The list only ever holds OPEN items, so this
 *  is the only way the tab can surface a closed or merged issue/PR. `enabled` is what keeps it
 *  cheap: the caller turns it on only for a non-empty query that the in-memory filter could not
 *  satisfy, and only after debouncing — every call is a `gh` subprocess. `staleTime` matches the
 *  tab's other GitHub queries so re-typing the same query does not re-shell. Degrade is silent:
 *  an unavailable payload renders as "could not search", never an error boundary. */
export function useGithubSearch(kind: 'issue' | 'pr', query: string, enabled = true) {
  return useQuery({
    queryKey: queryKeys.githubSearch(kind, query),
    queryFn: ({ signal }) => getGithubSearch(kind, query, {}, { signal }),
    enabled: enabled && query.trim() !== '',
    staleTime: 60_000,
  })
}
