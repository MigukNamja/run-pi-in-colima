import { useEffect, useRef, useState } from 'react'

/** The first cursor page size. Totals are supplied independently by GitHub's GraphQL connection. */
export const LIST_LIMIT = 50

/** How many on-screen PR rows one checks request covers (matches the server's `GH_CHECKS_MAX`).
 *  The visible window is hydrated first; without virtualization (Phase 2) rows past this stay
 *  glyph-less, exactly as a PR with no CI would. */
export const CHECKS_WINDOW = 100

/** How long the search box must be idle before the cross-state fallback (#730) fires. Every
 *  search is a `gh` subprocess against GitHub's rate-limited search API, so this is a cost
 *  control, not a polish detail. */
export const SEARCH_DEBOUNCE_MS = 350

/** `value`, but only after it has stopped changing for `delay` ms. Local to this route — the
 *  search fallback is the one place in the cockpit that pays a subprocess per keystroke. */
export function useDebouncedValue<T>(value: T, delay: number): T {
  const [settled, setSettled] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delay)
    return () => clearTimeout(timer)
  }, [value, delay])
  return settled
}

/** How far below the visible list the next page starts loading, so it usually lands before the
 *  user reaches the end. */
const LOAD_AHEAD_PX = 600

/**
 * Scroll-driven paging: calls `loadMore` whenever the returned sentinel ref comes within
 * `LOAD_AHEAD_PX` of the list pane's visible bottom. The observer is rebuilt every time `enabled`
 * flips back on (after each page lands), and a fresh observer reports its initial state — so a
 * sentinel still in view after a short page keeps loading until it scrolls out or pages run out.
 */
export function useLoadMoreSentinel(enabled: boolean, loadMore: () => void) {
  const [sentinel, setSentinel] = useState<HTMLElement | null>(null)
  const loadMoreRef = useRef(loadMore)
  useEffect(() => {
    loadMoreRef.current = loadMore
  })
  useEffect(() => {
    if (!enabled || !sentinel || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) loadMoreRef.current()
      },
      {
        root: sentinel.closest<HTMLElement>('[data-slot="gh-list"]'),
        rootMargin: `0px 0px ${LOAD_AHEAD_PX}px 0px`,
      },
    )
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [enabled, sentinel])
  return setSentinel
}

export type GithubView = 'issues' | 'prs'
