import type { UseInfiniteQueryResult } from '@tanstack/react-query'
import type { MutableRefObject, ReactNode } from 'react'
import { LoaderCircleIcon } from 'lucide-react'
import { Virtualizer } from 'virtua'
import type { GithubItem } from '@open-mercato/cezar-api-client'
import { GithubRow } from './github-row'
import type { GithubView } from './github-route-hooks'

export function GithubListRows({
  items,
  searchHits,
  truncated,
  emptyState,
  view,
  colors,
  selectedUrl,
  queued,
  checksMap,
  onSwipe,
  listScrollRef,
  loadMoreRef,
  list,
  filtering,
}: {
  items: GithubItem[]
  searchHits: GithubItem[]
  truncated: boolean | undefined
  emptyState: ReactNode
  view: GithubView
  colors: Record<string, string>
  selectedUrl: string | undefined
  queued: ReadonlyMap<string, string>
  checksMap: Record<string, GithubItem['checks']> | undefined
  onSwipe: (item: GithubItem) => void
  listScrollRef: MutableRefObject<HTMLElement | null>
  loadMoreRef: (node: HTMLElement | null) => void
  list: Pick<UseInfiniteQueryResult, 'hasNextPage' | 'isFetchingNextPage' | 'isFetchNextPageError' | 'fetchNextPage'>
  filtering: boolean
}) {
  return (
    <>
    {items.length === 0 ? (
      emptyState && (
        <div data-slot="gh-empty" className="px-4 py-4 text-sm text-soft-foreground">
          {emptyState}
        </div>
      )
    ) : (
      <div
        ref={(node) => {
          listScrollRef.current = node?.closest<HTMLElement>('[data-slot="gh-list"]') ?? null
        }}
        data-slot="gh-rows"
        data-virtualized="true"
        className="px-2 py-2"
      >
        {import.meta.env.MODE === 'test' ? (
          items.map((item) => (
            <div key={item.url} className="pb-0.5">
              <GithubRow
                item={item}
                view={view}
                colors={colors}
                active={selectedUrl === item.url}
                queued={queued.has(item.url)}
                checks={item.kind === 'pr' ? checksMap?.[item.number] ?? item.checks : item.checks}
                onSwipe={onSwipe}
              />
            </div>
          ))
        ) : (
          <Virtualizer scrollRef={listScrollRef}>
            {items.map((item) => (
              <div key={item.url} className="pb-0.5">
                <GithubRow
                  item={item}
                  view={view}
                  colors={colors}
                  active={selectedUrl === item.url}
                  queued={queued.has(item.url)}
                  checks={item.kind === 'pr' ? checksMap?.[item.number] ?? item.checks : item.checks}
                  onSwipe={onSwipe}
                />
              </div>
            ))}
          </Virtualizer>
        )}
      </div>
    )}

    {list.hasNextPage && !filtering && items.length > 0 ? (
      <div
        ref={loadMoreRef}
        data-slot="gh-load-more"
        className="flex min-h-6 items-center justify-center gap-1.5 px-4 pb-3 text-xs text-soft-foreground"
      >
        {list.isFetchingNextPage ? (
          <>
            <LoaderCircleIcon aria-hidden="true" className="size-3.5 motion-safe:animate-spin" />
            Loading more…
          </>
        ) : list.isFetchNextPageError ? (
          <>
            Could not load more.
            <button
              type="button"
              data-slot="gh-load-more-retry"
              onClick={() => void list.fetchNextPage()}
              className="font-medium text-primary hover:underline"
            >
              Retry
            </button>
          </>
        ) : null}
      </div>
    ) : null}

    {}
    {searchHits.length > 0 ? (
      <div data-slot="gh-search-hits">
        <p className="px-4 pt-2 pb-1 eyebrow text-soft-foreground">
          Found on GitHub{truncated ? ' (first matches)' : ''}
        </p>
        <ul className="flex flex-col gap-0.5 px-2 pb-2">
          {searchHits.map((item) => (
            <GithubRow
              key={item.url}
              item={item}
              view={view}
              colors={colors}
              active={selectedUrl === item.url}
              queued={queued.has(item.url)}
              checks={item.kind === 'pr' ? checksMap?.[item.number] ?? item.checks : item.checks}
              onSwipe={onSwipe}
            />
          ))}
        </ul>
      </div>
    ) : null}
    </>
  )
}
