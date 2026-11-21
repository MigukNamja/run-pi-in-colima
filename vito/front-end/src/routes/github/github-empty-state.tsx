import { LoaderCircleIcon } from 'lucide-react'
import { type ReactNode } from 'react'
import type { GithubView } from './github-route-hooks'

export function githubEmptyState({
  view,
  filtering,
  searching,
  query,
  hasSearchHits,
  searchPayloadPresent,
  searchFailed,
  searchFailureReason,
}: {
  view: GithubView
  filtering: boolean
  searching: boolean
  query: string
  hasSearchHits: boolean
  searchPayloadPresent: boolean
  searchFailed: boolean
  searchFailureReason: string
}): ReactNode {
  return !filtering ? (
    <p>No open {view === 'issues' ? 'issues' : 'pull requests'}.</p>
  ) : searching ? (
    <p className="flex items-center gap-1.5">
      <LoaderCircleIcon aria-hidden="true" className="size-3.5 motion-safe:animate-spin" />
      Searching GitHub for “{query.trim()}”…
    </p>
  ) : hasSearchHits ? null : searchFailed ? (
    <p>
      No open {view === 'issues' ? 'issues' : 'pull requests'} match your filter, and GitHub could
      not be searched: {searchFailureReason}.
    </p>
  ) : searchPayloadPresent ? (
    <p>
      No {view === 'issues' ? 'issues' : 'pull requests'} match your filter — open, closed or
      merged.
    </p>
  ) : (
    <p>No open {view === 'issues' ? 'issues' : 'pull requests'} match your filter.</p>
  )
}
