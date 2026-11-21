import { TriangleAlertIcon } from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import { useParams } from 'react-router'
import { Navigate } from '@/lib/project-router'
import { useGithubInfinite, useGithubChecks, useGithubSearch, useHealth, useUiState } from '@/api/queries'
import { IssueBrowserLayout } from '@/components/issue-browser-layout'
import { CenteredState } from '@/components/centered-state'
import { allLabels, filterGithubItems, shouldSearchForge, sortGithubItems, type GithubSort } from './github-filter'
import { GithubLoading } from './github-loading'
import { SwipeLaunchSheet } from './swipe-launch'
import { GithubDetailPane } from './github-detail-pane'
import { githubEmptyState } from './github-empty-state'
import { useHandoffState } from './github-handoff-state'
import { GithubListHeader } from './github-list-header'
import { GithubListRows } from './github-list-rows'
import { LIST_LIMIT, SEARCH_DEBOUNCE_MS, useDebouncedValue, useLoadMoreSentinel, type GithubView } from './github-route-hooks'
import { mergeGithubPages, useGithubRefresh, useGithubSaves } from './github-route-state'
import { deriveSearchView, useCheckPrNumbers } from './github-route-derive'
import { GithubUnavailable } from './github-unavailable'

/**
 * `/github` — the forge tab rebuilt in React (R6 Step 1.1, spec §"GitHub tab (forge tab)"):
 * functionally the legacy tab — issues/PRs lists, a detail pane with markdown body + label
 * chips + checks badge, drag-to-composer, hand-to-agent — with the chip walls replaced by
 * searchable cmdk dropdowns (#385) and every surface a URL: `/github` (issues),
 * `/github/prs`, `/github/issues/:n`, `/github/prs/:n`. PR rows also carry a compact checks
 * glyph (#400) — the same tones as the detail pane's `ChecksBadge`, just the symbol.
 *
 * Data loads in cheap cursor pages (#664/#1261): the list call no longer fetches
 * `statusCheckRollup` or bodies, while exact open totals and comment counts come from lightweight
 * GraphQL fields. PR checks are hydrated lazily for the visible rows, and selected body/diffstat
 * details arrive through the background thread request. A cheap React-Query prefetch on row
 * hover/focus warms the thread so an opened item is usually instant.
 *
 * Gating: the nav item is hidden by the shell when health reports no forge — but the URL
 * stays reachable (pasted links), so an unavailable payload renders the honest explainer
 * with the server's own reason, never an error.
 */


export { groupCommitRuns, type GroupedRow, type ThreadRow } from './github-thread-rows'
export type { GithubView } from './github-route-hooks'

/**
 * The GitHub tab itself, and — under `index` — the bare `/github` entry point.
 *
 * **`index` (#417)** restores the last-selected sub-tab instead of always defaulting to Issues.
 * Only the bare path redirects — `/github/prs` and the `:n` deep links always
 * render exactly what their URL says, memory or not, so a pasted link never surprises.
 *
 * A one-way check, not a live sync: it reads `ui-state.json` once per mount and either renders
 * Issues or hands off to `/github/prs`. It never redirects back to Issues from `/github/prs` —
 * that URL is authoritative on its own.
 *
 * It is an `index` FLAG on this component rather than a wrapper component of its own, and that
 * matters: React reconciles by element TYPE at a position, so a `/github` route rendering some
 * other component unmounts `GithubRoute` on the hop to `/github/issues/:n` and takes its state
 * with it — including the search text, which is the only thing that can resolve a cross-state
 * hit (#730). See the `index` early return below.
 */
export function GithubRoute({
  view,
  changes = false,
  index = false,
}: {
  view: GithubView
  changes?: boolean
  /** This is the bare `/github` index (#417): restore the remembered sub-tab before rendering. */
  index?: boolean
}) {
  const { n } = useParams()
  const list = useGithubInfinite(LIST_LIMIT)
  const automationsAvailable = useHealth().data?.capabilities?.automations === true
  const gh = useMemo(() => mergeGithubPages(list.data?.pages), [list.data])

  const uiState = useUiState()
  const sort: GithubSort = uiState.data?.githubSort === 'oldest' ? 'oldest' : 'newest'
  const sortedPrs = useMemo(
    () => (gh?.available ? sortGithubItems(gh.prs, sort) : []),
    [gh, sort],
  )

  const selectedNumber = n === undefined ? null : Number.parseInt(n, 10)
  const checkPrNumbers = useCheckPrNumbers(gh, sortedPrs, view, selectedNumber)
  const checksQuery = useGithubChecks(checkPrNumbers, view === 'prs')
  const checksMap = checksQuery.data?.available ? checksQuery.data.checks : undefined

  const { saveGithubView, saveGithubSort } = useGithubSaves()

  const openThreadRef = useRef<{ kind: 'issue' | 'pr'; number: number } | null>(null)

  const refresh = useGithubRefresh(openThreadRef, checkPrNumbers)

  const handoff = useHandoffState(uiState.data?.skillUsage)
  const { workflows, engine, skillList, queued, markQueued } = handoff
  const [query, setQuery] = useState('')
  const [labelFilter, setLabelFilter] = useState<readonly string[]>([])
  const filtering = query.trim() !== '' || labelFilter.length > 0
  const listScrollRef = useRef<HTMLElement | null>(null)
  const loadMoreRef = useLoadMoreSentinel(
    list.hasNextPage && !list.isFetchingNextPage && !list.isFetchNextPageError && !filtering,
    () => void list.fetchNextPage(),
  )

  const debouncedQuery = useDebouncedValue(query, SEARCH_DEBOUNCE_MS)
  const openItems = useMemo(
    () => (gh?.available ? (view === 'issues' ? sortGithubItems(gh.issues, sort) : sortedPrs) : []),
    [gh, view, sort, sortedPrs],
  )
  const localMatches = useMemo(
    () => filterGithubItems(openItems, { query: debouncedQuery, labels: labelFilter }).length,
    [openItems, debouncedQuery, labelFilter],
  )
  const searchWanted = shouldSearchForge(debouncedQuery, localMatches)
  const forgeSearch = useGithubSearch(view === 'issues' ? 'issue' : 'pr', debouncedQuery, searchWanted)

  if (index && uiState.data?.githubView === 'prs') {
    return <Navigate to="/github/prs" replace />
  }

  if (!gh) {
    if (list.isError) {
      return (
        <div data-route="github" className="flex min-h-full flex-col">
          <CenteredState
            icon={<TriangleAlertIcon />}
            tone="danger"
            title="Could not load GitHub"
            subtitle={list.error.message}
          />
        </div>
      )
    }
    return <GithubLoading />
  }

  openThreadRef.current = null

  if (!gh.available) {
    return <GithubUnavailable reason={gh.reason} pending={refresh.isPending} onRetry={() => refresh.mutate()} />
  }

  const allItems = openItems
  const items = filterGithubItems(allItems, { query, labels: labelFilter })
  const { searchPayload, searchHits, searching, searchFailed, searchFailureReason } = deriveSearchView({
    items,
    searchWanted,
    forgeSearch,
    labelFilter,
    sort,
    query,
    debouncedQuery,
  })
  const labelColors = { ...(searchPayload?.labelColors ?? {}), ...(gh.labelColors ?? {}) }
  const labelOptions = allLabels(allItems)
  const number = n === undefined ? null : Number.parseInt(n, 10)
  const selected =
    number === null
      ? (items[0] ?? searchHits[0] ?? null)
      : (allItems.find((item) => item.number === number) ??
        searchHits.find((item) => item.number === number) ??
        null)
  openThreadRef.current = selected ? { kind: selected.kind, number: selected.number } : null

  const listPath = view === 'issues' ? '/github' : '/github/prs'

  const emptyState = githubEmptyState({
    view,
    filtering,
    searching,
    query,
    hasSearchHits: searchHits.length > 0,
    searchPayloadPresent: searchPayload !== null,
    searchFailed,
    searchFailureReason,
  })

  return (
    <IssueBrowserLayout name="gh" route="github" selected={n !== undefined} list={<>
        <GithubListHeader
          gh={gh}
          view={view}
          sort={sort}
          automationsAvailable={automationsAvailable}
          refreshPending={refresh.isPending}
          onRefresh={() => refresh.mutate()}
          onSaveView={saveGithubView}
          onSaveSort={saveGithubSort}
          query={query}
          onQueryChange={setQuery}
          labelOptions={labelOptions}
          labelColors={labelColors}
          labelFilter={labelFilter}
          onLabelFilterChange={setLabelFilter}
        />

        <GithubListRows
          items={items}
          searchHits={searchHits}
          truncated={searchPayload?.truncated}
          emptyState={emptyState}
          view={view}
          colors={labelColors}
          selectedUrl={selected?.url}
          queued={queued}
          checksMap={checksMap}
          onSwipe={handoff.openSwipeLaunch}
          listScrollRef={listScrollRef}
          loadMoreRef={loadMoreRef}
          list={list}
          filtering={filtering}
        />

        <SwipeLaunchSheet
          item={handoff.swipeItem}
          open={handoff.swipeOpen}
          onOpenChange={handoff.setSwipeOpen}
          workflows={workflows.data?.workflows ?? []}
          skills={skillList}
          engine={engine}
          onQueued={markQueued}
        />
    </>} detail={<>
        <GithubDetailPane
          selected={selected}
          number={number}
          view={view}
          listPath={listPath}
          colors={labelColors}
          changes={changes}
          checksMap={checksMap}
          handoff={handoff}
        />
    </>} />
  )
}
