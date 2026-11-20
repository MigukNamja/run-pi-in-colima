import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { GithubItem } from '@open-mercato/cezar-api-client'

import { GITHUB, ISSUE_139, type SentRequest } from './github-test-fixtures'
import { jsonResponse, stubFetch } from './github-test-harness'
import { installGithubHooks, renderAt, rows } from './github-test-ui'

installGithubHooks()

describe('scroll-driven paging', () => {
  /** jsdom has no IntersectionObserver; this one lets a test say "the sentinel scrolled into view". */
  let observers: { target: Element | null; root: Element | null; fire: (visible: boolean) => void }[]
  beforeEach(() => {
    observers = []
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(cb: (entries: { isIntersecting: boolean }[]) => void, opts: { root?: Element | null }) {
          const record = { target: null as Element | null, root: opts.root ?? null, fire: (v: boolean) => cb([{ isIntersecting: v }]) }
          observers.push(record)
          this.observe = (el: Element) => { record.target = el }
          this.disconnect = () => { record.target = null }
        }
        observe: (el: Element) => void
        disconnect: () => void
        unobserve() {}
      },
    )
  })

  const ISSUE_120: GithubItem = { ...ISSUE_139, number: 120, title: 'Older issue', url: 'https://github.com/acme/demo/issues/120' }
  const listPage = (path: string) => path === '/api/v1/github' || path.startsWith('/api/v1/github?')
  const sentinel = () => document.querySelector('[data-slot="gh-load-more"]')
  const live = () => observers.filter((o) => o.target !== null)

  /** First list page carries a cursor; the cursored page carries ISSUE_120 and ends the list. */
  function stubPaged(): SentRequest[] {
    const sent = stubFetch()
    const base = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const path = String(input)
      if ((init?.method ?? 'GET') === 'GET' && listPage(path)) {
        sent.push({ path, method: 'GET', body: undefined })
        return path.includes('issuesCursor=')
          ? jsonResponse({ ...GITHUB, issues: [ISSUE_120], prs: [], issuesNextCursor: null, prsNextCursor: null })
          : jsonResponse({ ...GITHUB, issuesNextCursor: 'c1', prsNextCursor: null })
      }
      return base(input, init)
    })
    return sent
  }

  it('fetches the next page when the sentinel scrolls into view, with no button', async () => {
    const sent = stubPaged()
    renderAt('/github')
    await waitFor(() => expect(rows()).toHaveLength(2))
    expect(screen.queryByRole('button', { name: /load more/i })).toBeNull()
    await waitFor(() => expect(live()).toHaveLength(1))
    expect(live()[0]!.root?.getAttribute('data-slot')).toBe('gh-list')
    expect(live()[0]!.target).toBe(sentinel())

    act(() => live()[0]!.fire(true))
    await waitFor(() => expect(rows().map((row) => row.dataset.number)).toEqual(['142', '139', '120']))
    expect(sent.filter((r) => listPage(r.path) && r.path.includes('issuesCursor=c1'))).toHaveLength(1)
    expect(sentinel()).toBeNull()
    expect(live()).toHaveLength(0)
  })

  it('marks the exhausted side done so the server does not restart it (#1750)', async () => {
    const sent = stubFetch()
    const base = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const path = String(input)
      if ((init?.method ?? 'GET') === 'GET' && listPage(path)) {
        sent.push({ path, method: 'GET', body: undefined })
        return path.includes('issuesCursor=')
          ? jsonResponse({ ...GITHUB, issues: [ISSUE_120], prs: [], issuesNextCursor: null, prsNextCursor: null })
          : jsonResponse({ ...GITHUB, issuesNextCursor: 'c1', prsNextCursor: null })
      }
      return base(input, init)
    })
    renderAt('/github')
    await waitFor(() => expect(live()).toHaveLength(1))
    act(() => live()[0]!.fire(true))
    await waitFor(() => expect(sent.some((r) => r.path.includes('issuesCursor=c1'))).toBe(true))
    const next = sent.find((r) => r.path.includes('issuesCursor=c1'))!
    expect(next.path).toContain('prsDone=1')
    expect(next.path).not.toContain('issuesDone')
  })

  it('does not fetch while the sentinel stays out of view', async () => {
    const sent = stubPaged()
    renderAt('/github')
    await waitFor(() => expect(live()).toHaveLength(1))
    act(() => live()[0]!.fire(false))
    await new Promise((r) => setTimeout(r, 20))
    expect(sent.filter((r) => r.path.includes('issuesCursor='))).toHaveLength(0)
    expect(rows()).toHaveLength(2)
  })

  it('a failed page stops auto-paging and offers a retry instead of looping', async () => {
    const sent = stubPaged()
    const paged = vi.mocked(fetch).getMockImplementation()!
    let failNext = true
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input).includes('issuesCursor=') && failNext) {
        failNext = false
        sent.push({ path: String(input), method: 'GET', body: undefined })
        return jsonResponse({ error: 'boom' }, 400)
      }
      return paged(input, init)
    })
    renderAt('/github')
    await waitFor(() => expect(live()).toHaveLength(1))
    act(() => live()[0]!.fire(true))
    const retry = await screen.findByRole('button', { name: 'Retry' })
    expect(live()).toHaveLength(0)
    expect(sent.filter((r) => r.path.includes('issuesCursor='))).toHaveLength(1)

    fireEvent.click(retry)
    await waitFor(() => expect(rows().map((row) => row.dataset.number)).toEqual(['142', '139', '120']))
  })

  it('offers no paging while a search narrows the list', async () => {
    stubPaged()
    renderAt('/github')
    await waitFor(() => expect(sentinel()).not.toBeNull())
    fireEvent.change(document.querySelector('[data-slot="gh-search"]')!, { target: { value: '142' } })
    await waitFor(() => expect(rows()).toHaveLength(1))
    expect(sentinel()).toBeNull()
    expect(live()).toHaveLength(0)
  })

  it('renders no paging affordance when the first page is the whole list', async () => {
    stubFetch()
    renderAt('/github')
    await waitFor(() => expect(rows()).toHaveLength(2))
    expect(sentinel()).toBeNull()
  })
})

describe('remembering the last-selected tab (#417)', () => {
  it('clicking Pull requests persists the choice via PUT /api/v1/ui-state', async () => {
    const sent = stubFetch()
    renderAt('/github')
    await waitFor(() => expect(rows()).toHaveLength(2))

    fireEvent.click(screen.getByRole('link', { name: /Pull requests/ }))

    await waitFor(() =>
      expect(sent.some((request) => request.method === 'PUT' && request.path === '/api/v1/ui-state')).toBe(
        true,
      ),
    )
    const put = sent.find((request) => request.method === 'PUT' && request.path === '/api/v1/ui-state')
    expect(put?.body).toEqual({ githubView: 'prs' })
  })

  it('opening /github restores "prs" when that was the last-selected tab', async () => {
    stubFetch({ 'GET /api/v1/ui-state': () => jsonResponse({ githubView: 'prs' }) })
    renderAt('/github')

    await waitFor(() => expect(rows()).toHaveLength(1))
    expect(rows()[0]?.getAttribute('href')).toBe('/github/prs/137')
  })

  it('opening /github falls back to Issues when nothing was ever remembered', async () => {
    stubFetch({ 'GET /api/v1/ui-state': () => jsonResponse({}) })
    renderAt('/github')

    await waitFor(() => expect(rows()).toHaveLength(2))
    expect(rows()[0]?.getAttribute('href')).toBe('/github/issues/142')
  })

  it('clicking Issues while "prs" is remembered switches to Issues instead of bouncing back', async () => {
    stubFetch({ 'GET /api/v1/ui-state': () => jsonResponse({ githubView: 'prs' }) })
    renderAt('/github/prs')
    await waitFor(() => expect(rows()).toHaveLength(1))

    fireEvent.click(screen.getByRole('link', { name: /^Issues/ }))

    await waitFor(() => expect(rows()).toHaveLength(2))
    expect(rows().map((row) => row.dataset.number)).toEqual(['142', '139'])
  })
})
