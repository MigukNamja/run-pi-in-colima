import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import type { GithubData, GithubItem } from '@open-mercato/cezar-api-client'

import { GITHUB, ISSUE_142, PR_137, type SentRequest } from './github-test-fixtures'
import { jsonResponse, stubFetch } from './github-test-harness'
import { installGithubHooks, renderAt, rows } from './github-test-ui'

installGithubHooks()

/**
 * The newest/oldest toggle (#gh-sort). The tab could only ever show the newest first, so the
 * oldest open item — the one that has been waiting longest, which is exactly what a backlog sweep
 * is looking for — sat at the bottom of an unbounded list. The control flips the rendered order
 * and, like the sub-tab beside it, survives a reload.
 */
describe('sorting the list newest or oldest first', () => {
  const sortButton = (name: 'Newest' | 'Oldest') =>
    within(screen.getByRole('group', { name: 'Sort order' })).getByRole('button', { name })

  /**
   * `stubFetch`, with a ui-state route that behaves like the real one: `PUT` merges the body
   * SHALLOWLY into the stored state and answers the whole merged object, which the tab writes
   * back into its cache. The bare `stubFetch` catch-all answers `{}` instead, so a PUT would
   * wipe the optimistic patch and undo the click a moment after it landed — a test artifact, not
   * the behavior, and one that would hide a real regression in either direction.
   */
  function stubUiStateFetch(
    overrides: Record<string, () => Response | Promise<Response>> = {},
    initial: Record<string, unknown> = {},
  ): SentRequest[] {
    const state: Record<string, unknown> = { ...initial }
    let sent: SentRequest[] | null = null
    sent = stubFetch({
      'GET /api/v1/ui-state': () => jsonResponse({ ...state }),
      'PUT /api/v1/ui-state': () => {
        const last = sent
          ?.filter((request) => request.method === 'PUT' && request.path === '/api/v1/ui-state')
          .at(-1)
        Object.assign(state, last?.body ?? {})
        return jsonResponse({ ...state })
      },
      ...overrides,
    })
    return sent
  }

  it('defaults to newest first, and says so on the control', async () => {
    stubUiStateFetch()
    renderAt('/github')

    await waitFor(() => expect(rows()).toHaveLength(2))
    expect(rows().map((row) => row.dataset.number)).toEqual(['142', '139'])
    expect(sortButton('Newest').getAttribute('aria-pressed')).toBe('true')
    expect(sortButton('Oldest').getAttribute('aria-pressed')).toBe('false')
  })

  it('clicking Oldest reverses the rows and persists the choice', async () => {
    const sent = stubUiStateFetch()
    renderAt('/github')
    await waitFor(() => expect(rows()).toHaveLength(2))

    fireEvent.click(sortButton('Oldest'))

    await waitFor(() => expect(rows().map((row) => row.dataset.number)).toEqual(['139', '142']))
    expect(sortButton('Oldest').getAttribute('aria-pressed')).toBe('true')
    const put = sent.find((request) => request.method === 'PUT' && request.path === '/api/v1/ui-state')
    expect(put?.body).toEqual({ githubSort: 'oldest' })
    expect(sent.filter((r) => r.method === 'GET' && r.path.startsWith('/api/v1/github?'))).toHaveLength(1)
  })

  it('opening the tab restores a remembered "oldest"', async () => {
    stubUiStateFetch({}, { githubSort: 'oldest' })
    renderAt('/github')

    await waitFor(() => expect(rows().map((row) => row.dataset.number)).toEqual(['139', '142']))
    expect(sortButton('Oldest').getAttribute('aria-pressed')).toBe('true')
  })

  it('an unknown stored order falls back to newest rather than rendering nothing', async () => {
    stubUiStateFetch({}, { githubSort: 'alphabetical' })
    renderAt('/github')

    await waitFor(() => expect(rows().map((row) => row.dataset.number)).toEqual(['142', '139']))
    expect(sortButton('Newest').getAttribute('aria-pressed')).toBe('true')
  })

  it('the order survives switching sub-tabs, and applies to PRs too', async () => {
    const olderPr: GithubItem = {
      ...PR_137,
      number: 120,
      url: 'https://github.com/acme/demo/pull/120',
      createdAt: '2026-06-01T08:00:00.000Z',
    }
    stubUiStateFetch({
      'GET /api/v1/github?limit=50': () => jsonResponse({ ...GITHUB, prs: [PR_137, olderPr] }),
      'GET /api/v1/github/checks?prs=137%2C120': () => jsonResponse({ available: true, checks: {} }),
      'GET /api/v1/github/checks?prs=120%2C137': () => jsonResponse({ available: true, checks: {} }),
    })
    renderAt('/github')
    await waitFor(() => expect(rows()).toHaveLength(2))

    fireEvent.click(sortButton('Oldest'))
    await waitFor(() => expect(rows().map((row) => row.dataset.number)).toEqual(['139', '142']))

    fireEvent.click(screen.getByRole('link', { name: /Pull requests/ }))
    await waitFor(() => expect(rows().map((row) => row.dataset.number)).toEqual(['120', '137']))
    expect(sortButton('Oldest').getAttribute('aria-pressed')).toBe('true')
  })

  it('reorders the cross-state search hits by the same control (#730)', async () => {
    const closedOld: GithubItem = {
      ...ISSUE_142,
      number: 90,
      url: 'https://github.com/acme/demo/issues/90',
      title: 'deploy went sideways',
      createdAt: '2026-05-01T08:00:00.000Z',
    }
    const closedNew: GithubItem = {
      ...ISSUE_142,
      number: 91,
      url: 'https://github.com/acme/demo/issues/91',
      title: 'deploy retried',
      createdAt: '2026-06-01T08:00:00.000Z',
    }
    stubUiStateFetch({
      'GET /api/v1/github/search?kind=issue&q=deploy': () =>
        jsonResponse({ available: true, items: [closedOld, closedNew] }),
    })
    renderAt('/github')
    await waitFor(() => expect(rows()).toHaveLength(2))

    fireEvent.change(document.querySelector<HTMLInputElement>('[data-slot="gh-search"]')!, {
      target: { value: 'deploy' },
    })

    const hitNumbers = () =>
      [...document.querySelectorAll<HTMLElement>('[data-slot="gh-search-hits"] [data-slot="gh-row"]')].map(
        (row) => row.dataset.number,
      )
    await waitFor(() => expect(hitNumbers()).toEqual(['91', '90']))

    fireEvent.click(sortButton('Oldest'))
    await waitFor(() => expect(hitNumbers()).toEqual(['90', '91']))
  })
})

describe('the unavailable forge state', () => {
  it('renders the server reason and the gh hint, and Try again refetches with refresh=1', async () => {
    const unavailable: GithubData = { available: false, reason: 'gh not installed', issues: [], prs: [] }
    const sent = stubFetch({
      'GET /api/v1/github?limit=50': () => jsonResponse(unavailable),
      'GET /api/v1/github?limit=50&refresh=1': () => jsonResponse(unavailable),
    })
    renderAt('/github')

    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 1, name: 'GitHub is unavailable here' })).toBeTruthy(),
    )
    expect(screen.getByText('gh not installed')).toBeTruthy()
    expect(sent.some((request) => request.path === '/api/v1/github?limit=50')).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() =>
      expect(sent.some((request) => request.path === '/api/v1/github?limit=50&refresh=1')).toBe(true),
    )
  })
})
