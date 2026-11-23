import { act, fireEvent, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { GithubItem } from '@open-mercato/cezar-api-client'
import { jsonResponse, stubFetch } from './github-test-harness'
import { detail, installGithubHooks, renderAt, rows } from './github-test-ui'

installGithubHooks()

/**
 * Cross-state search fallback (#730).
 *
 * The tab's list holds the OPEN set only, and its search box is an in-memory filter over exactly
 * that payload — so before this, a closed or merged PR could not be found by number or by title,
 * no matter what the user typed. These tests pin the user-visible half of the fix: the fallback
 * fires when (and only when) the local filter comes up empty, its hits are rendered and openable,
 * and both the "still searching" and "could not search" states are honest.
 */
describe('cross-state search fallback (#730)', () => {
  const MERGED_PR: GithubItem = {
    kind: 'pr',
    number: 4507,
    title: 'reconcile payment-session amount with order total',
    author: 'wojciechszyjka',
    createdAt: '2026-07-25T07:08:17.000Z',
    labels: ['security'],
    body: 'A merged PR — never present in the open list.',
    url: 'https://github.com/acme/demo/pull/4507',
    comments: 20,
    isDraft: false,
    checks: null,
  }

  const searchBox = () => document.querySelector<HTMLInputElement>('[data-slot="gh-search"]')!

  const hits = () => document.querySelector('[data-slot="gh-search-hits"]')

  const CLOSED_ISSUE: GithubItem = {
    kind: 'issue',
    number: 4507,
    title: 'payment session amount drifts from the order total',
    author: 'wojciechszyjka',
    createdAt: '2026-07-25T07:08:17.000Z',
    labels: ['bug'],
    body: 'A closed issue — never present in the open list.',
    url: 'https://github.com/acme/demo/issues/4507',
    comments: 4,
  }

  /**
   * CLICKING a hit, not deep-linking to it — the test above renders `/github/prs/4507` directly
   * and types, so it never exercises the navigation a real user makes.
   *
   * These two cover the click path on both tabs against this file's richer fixtures. They do NOT
   * pin the route wiring: the map in `renderAt` is a hand-written copy of `routes.tsx`, so it
   * cannot catch a defect that lives in the real one — and one did (a wrapper component on
   * `/github` remounted the route on the hop and reset the search text). That guard is
   * `github-route-wiring.test.tsx`, which drives the real `AppRoutes`.
   */
  it('keeps a clicked cross-state hit open across the /github → /github/issues/:n hop', async () => {
    stubFetch({
      'GET /api/v1/github/search?kind=issue&q=4507': () =>
        jsonResponse({ available: true, items: [CLOSED_ISSUE] }),
    })
    renderAt('/github')
    await waitFor(() => expect(rows()).toHaveLength(2))

    fireEvent.change(searchBox(), { target: { value: '4507' } })
    await waitFor(() => expect(hits()).not.toBeNull(), { timeout: 3000 })

    fireEvent.click(within(hits() as HTMLElement).getByRole('link'))

    await waitFor(
      () => expect(detail()?.textContent).toContain('payment session amount drifts'),
      { timeout: 3000 },
    )
    expect(searchBox().value).toBe('4507')
    expect(hits()).not.toBeNull()
    expect(detail()?.textContent ?? '').not.toContain('is not among the open issues')
  })

  it('keeps a clicked cross-state hit open across the /github/prs → /github/prs/:n hop', async () => {
    stubFetch({
      'GET /api/v1/github/search?kind=pr&q=4507': () =>
        jsonResponse({ available: true, items: [MERGED_PR] }),
    })
    renderAt('/github/prs')
    await waitFor(() => expect(rows()).toHaveLength(1))

    fireEvent.change(searchBox(), { target: { value: '4507' } })
    await waitFor(() => expect(hits()).not.toBeNull(), { timeout: 3000 })

    fireEvent.click(within(hits() as HTMLElement).getByRole('link'))

    await waitFor(
      () => expect(detail()?.textContent).toContain('reconcile payment-session amount'),
      { timeout: 3000 },
    )
    expect(searchBox().value).toBe('4507')
    expect(hits()).not.toBeNull()
  })

  it('opens a searched item in the detail pane, like any listed row', async () => {
    stubFetch({
      'GET /api/v1/github/search?kind=pr&q=4507': () =>
        jsonResponse({ available: true, items: [MERGED_PR] }),
    })
    renderAt('/github/prs/4507')
    await waitFor(() => expect(document.querySelector('[data-slot="gh-search"]')).not.toBeNull())

    fireEvent.change(searchBox(), { target: { value: '4507' } })

    await waitFor(
      () => expect(detail()?.textContent).toContain('reconcile payment-session amount'),
      { timeout: 3000 },
    )
  })

  it('does not shell out while the local filter still matches something', async () => {
    const sent = stubFetch()
    renderAt('/github/prs')
    await waitFor(() => expect(rows()).toHaveLength(1))

    fireEvent.change(searchBox(), { target: { value: 'Stream' } })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 700))
    })

    expect(rows()).toHaveLength(1)
    expect(sent.some((r) => r.path.includes('/github/search'))).toBe(false)
  })

  it('says it is searching rather than claiming nothing exists', async () => {
    stubFetch({
      'GET /api/v1/github/search?kind=pr&q=4507': () =>
        new Promise<Response>(() => {}) as unknown as Response,
    })
    renderAt('/github/prs')
    await waitFor(() => expect(rows()).toHaveLength(1))

    fireEvent.change(searchBox(), { target: { value: '4507' } })

    await waitFor(
      () => expect(document.querySelector('[data-slot="gh-empty"]')?.textContent).toContain('Searching GitHub'),
      { timeout: 3000 },
    )
  })

  it('reports an unavailable search with the server’s own reason', async () => {
    stubFetch({
      'GET /api/v1/github/search?kind=pr&q=4507': () =>
        jsonResponse({ available: false, reason: 'HTTP 403: rate limit exceeded', items: [] }),
    })
    renderAt('/github/prs')
    await waitFor(() => expect(rows()).toHaveLength(1))

    fireEvent.change(searchBox(), { target: { value: '4507' } })

    await waitFor(
      () =>
        expect(document.querySelector('[data-slot="gh-empty"]')?.textContent).toContain(
          'rate limit exceeded',
        ),
      { timeout: 3000 },
    )
  })

  it('drops the empty-state wrapper entirely once hits arrive, so its padding leaves no gap (#838)', async () => {
    stubFetch({
      'GET /api/v1/github/search?kind=pr&q=4507': () =>
        jsonResponse({ available: true, items: [MERGED_PR] }),
    })
    renderAt('/github/prs')
    await waitFor(() => expect(rows()).toHaveLength(1))

    fireEvent.change(searchBox(), { target: { value: '4507' } })
    await waitFor(() => expect(hits()).not.toBeNull(), { timeout: 3000 })

    expect(document.querySelector('[data-slot="gh-empty"]')).toBeNull()
  })

  it('states plainly that nothing matched in ANY state when the search comes back empty', async () => {
    stubFetch()
    renderAt('/github/prs')
    await waitFor(() => expect(rows()).toHaveLength(1))

    fireEvent.change(searchBox(), { target: { value: 'nothing-matches-this' } })

    await waitFor(
      () =>
        expect(document.querySelector('[data-slot="gh-empty"]')?.textContent).toContain(
          'open, closed or merged',
        ),
      { timeout: 3000 },
    )
  })
})
