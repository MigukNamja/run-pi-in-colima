import { RefreshCwIcon, SearchIcon } from 'lucide-react'
import { Link } from '@/lib/project-router'
import type { GithubData } from '@open-mercato/cezar-api-client'
import { Segmented } from '@/components/segmented'
import { TabLink } from '@/components/tab-link'
import { shortAge } from '@/lib/format'
import { cn } from '@/lib/utils'
import type { GithubSort } from './github-filter'
import { LabelFilter } from './github-label'
import type { GithubView } from './github-route-hooks'

export function GithubListHeader({
  gh,
  view,
  sort,
  automationsAvailable,
  refreshPending,
  onRefresh,
  onSaveView,
  onSaveSort,
  query,
  onQueryChange,
  labelOptions,
  labelColors,
  labelFilter,
  onLabelFilterChange,
}: {
  gh: GithubData
  view: GithubView
  sort: GithubSort
  automationsAvailable: boolean
  refreshPending: boolean
  onRefresh: () => void
  onSaveView: (view: GithubView) => void
  onSaveSort: (sort: GithubSort) => void
  query: string
  onQueryChange: (query: string) => void
  labelOptions: readonly string[]
  labelColors: Record<string, string>
  labelFilter: readonly string[]
  onLabelFilterChange: (labels: string[]) => void
}) {
  return (
    <header data-slot="gh-header" className="sticky top-0 z-10 border-b border-border bg-background/95 px-4 pt-3 backdrop-blur">
      <div className="flex min-w-0 items-center gap-2.5">
        <h1 className="text-lg font-semibold">GitHub</h1>
        {gh.repo ? (
          <span data-slot="gh-repo" className="min-w-0 truncate font-mono text-meta text-soft-foreground">
            {gh.repo}
          </span>
        ) : null}
        {automationsAvailable ? (
          <Link
            to="/automations/new"
            className="ml-auto shrink-0 text-micro font-medium text-primary hover:underline"
          >
            Set up automations
          </Link>
        ) : null}
        <button
          type="button"
          data-slot="gh-refresh"
          title="Refresh from GitHub"
          disabled={refreshPending}
          onClick={() => onRefresh()}
          className={cn(
            'flex shrink-0 items-center gap-1 rounded-full border border-border px-1.5 py-px text-micro font-medium text-soft-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-55',
            !automationsAvailable && 'ml-auto',
          )}
        >
          <RefreshCwIcon
            aria-hidden="true"
            className={cn('size-[9px]', refreshPending && 'motion-safe:animate-spin')}
          />
          {gh.syncedAt ? `synced ${shortAge(gh.syncedAt)} ago` : 'refresh'}
        </button>
      </div>
      <div data-slot="gh-tabs" className="mt-2.5 flex items-end gap-1">
        <TabLink to="/github" active={view === 'issues'} onClick={() => onSaveView('issues')}>
          Issues · {countLabel(gh.issuesTotal ?? gh.issues.length)}
        </TabLink>
        <TabLink to="/github/prs" active={view === 'prs'} onClick={() => onSaveView('prs')}>
          Pull requests · {countLabel(gh.prsTotal ?? gh.prs.length)}
        </TabLink>
      </div>
      {}
      <div className="mt-2.5 flex flex-wrap items-center gap-2 pb-3">
        <div className="relative min-w-[11rem] flex-1">
          <SearchIcon
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-soft-foreground"
          />
          <input
            type="search"
            data-slot="gh-search"
            aria-label={`Search ${view}`}
            placeholder="Search #id, title, author…"
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            className="w-full rounded-md border border-input bg-card py-1 pr-2 pl-7 text-ui outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
          />
        </div>
        <LabelFilter
          options={labelOptions}
          colors={labelColors}
          selected={labelFilter}
          onChange={onLabelFilterChange}
        />
        {}
        <Segmented<GithubSort>
          slot="gh-sort"
          label="Sort order"
          value={sort}
          options={[
            { value: 'newest', label: 'Newest' },
            { value: 'oldest', label: 'Oldest' },
          ]}
          onChange={onSaveSort}
          className="shrink-0"
        />
      </div>
    </header>
  )
}

/** Counts are exact when supplied by the server; this fallback keeps older payloads readable. */
function countLabel(count: number): string {
  return String(count)
}
