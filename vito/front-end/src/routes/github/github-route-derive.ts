import { useMemo } from 'react'
import { useGithubSearch } from '@/api/queries'
import type { GithubItem, GithubData } from '@open-mercato/cezar-api-client'
import { filterGithubItems, sortGithubItems, type GithubSort } from './github-filter'
import { CHECKS_WINDOW, type GithubView } from './github-route-hooks'

export function useCheckPrNumbers(
  gh: GithubData | undefined,
  sortedPrs: GithubItem[],
  view: GithubView,
  selectedNumber: number | null,
): number[] {
  return useMemo(() => {
    if (!gh?.available) return []
    const nums = new Set<number>()
    if (view === 'prs' && selectedNumber !== null && Number.isInteger(selectedNumber)) {
      nums.add(selectedNumber)
    }
    for (const pr of sortedPrs) {
      if (nums.size >= CHECKS_WINDOW) break
      nums.add(pr.number)
    }
    return [...nums]
  }, [gh, sortedPrs, view, selectedNumber])
}

export function deriveSearchView({
  items,
  searchWanted,
  forgeSearch,
  labelFilter,
  sort,
  query,
  debouncedQuery,
}: {
  items: GithubItem[]
  searchWanted: boolean
  forgeSearch: ReturnType<typeof useGithubSearch>
  labelFilter: readonly string[]
  sort: GithubSort
  query: string
  debouncedQuery: string
}) {
  const searchPayload = searchWanted && forgeSearch.data?.available ? forgeSearch.data : null
  const listedNumbers = new Set(items.map((item) => item.number))
  const searchHits = searchPayload
    ? sortGithubItems(
        filterGithubItems(searchPayload.items, { labels: labelFilter }).filter(
          (item) => !listedNumbers.has(item.number),
        ),
        sort,
      )
    : []
  const searching =
    (query.trim() !== '' && query.trim() !== debouncedQuery.trim()) ||
    (searchWanted && forgeSearch.isPending)
  const searchFailed = searchWanted && (forgeSearch.data?.available === false || forgeSearch.isError)
  const searchFailureReason =
    forgeSearch.data?.available === false
      ? (forgeSearch.data.reason ?? 'unknown reason')
      : forgeSearch.error instanceof Error
        ? forgeSearch.error.message
        : 'the search request failed'
  return { searchPayload, searchHits, searching, searchFailed, searchFailureReason }
}
