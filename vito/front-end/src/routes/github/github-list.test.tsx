import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import type { GithubData, GithubItem } from '@open-mercato/cezar-api-client'

import { GITHUB, ISSUE_142, PR_137 } from './github-test-fixtures'
import { health, jsonResponse, stubFetch } from './github-test-harness'
import { detail, installGithubHooks, renderAt, rows } from './github-test-ui'

installGithubHooks()

describe('the GitHub tab lists', () => {
  it('shows issue ownership beside row navigation with separate external PR links (#1620)', async () => {
    stubFetch({ 'GET /api/v1/github?limit=50': () => jsonResponse({ ...GITHUB, issues: [{ ...ISSUE_142, assignees: ['grace'], linkedPrs: [{ number: 180, title: 'Fix the session refresh', url: 'https://github.com/acme/demo/pull/180', state: 'open', isDraft: false }] }] }) })
    renderAt('/github')
    const group = await screen.findByRole('group', { name: 'Issue #142 ownership' })
    expect(within(group).getByText('Assigned to @grace')).toBeTruthy()
    const pr = within(group).getByRole('link', { name: 'PR #180 · Open: Fix the session refresh' })
    expect(pr.parentElement?.closest('a')).toBeNull()
    const row = screen.getByRole('link', { name: /Login form drops session on refresh/ })
    fireEvent.click(row)
    expect(await screen.findByRole('heading', { name: 'Login form drops session on refresh' })).toBeTruthy()
  })

  it('/github renders the header, both count tabs, the issue rows, and the first issue’s detail', async () => {
    stubFetch()
    renderAt('/github')

    await waitFor(() => expect(document.querySelector('[data-slot="gh-header"]')).not.toBeNull())
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('GitHub')
    expect(document.querySelector('[data-slot="gh-repo"]')?.textContent).toBe('acme/demo')

    const tabs = [...document.querySelectorAll('[data-slot="gh-tabs"] a')].map((a) => ({
      text: a.textContent,
      href: a.getAttribute('href'),
      current: a.getAttribute('aria-current'),
    }))
    expect(tabs).toEqual([
      { text: 'Issues · 2', href: '/github', current: 'page' },
      { text: 'Pull requests · 1', href: '/github/prs', current: null },
    ])

    await waitFor(() => expect(rows()).toHaveLength(2))
    expect(rows().map((row) => row.dataset.number)).toEqual(['142', '139'])
    expect(rows()[0]?.getAttribute('href')).toBe('/github/issues/142')
    expect(rows()[0]?.getAttribute('title')).toBe('Drag into the composer to prefill a task')


    expect(rows()[0]?.getAttribute('aria-current')).toBe('page')
    await waitFor(() => expect(detail()?.textContent).toContain('Login form drops session'))
  })

  it('offers the automations shortcut only while the capability is on', async () => {
    stubFetch()
    renderAt('/github')
    await waitFor(() => expect(document.querySelector('[data-slot="gh-header"]')).not.toBeNull())
    expect(screen.queryByRole('link', { name: 'Set up automations' })).toBeNull()

    cleanup()
    stubFetch({
      'GET /api/v1/health': () => jsonResponse({
        ...health(['claude']),
        capabilities: { ...health(['claude']).capabilities, automations: true },
      }),
    })
    renderAt('/github')
    expect(await screen.findByRole('link', { name: 'Set up automations' })).not.toBeNull()
  })

  it('/github/prs lists pull requests', async () => {
    stubFetch()
    renderAt('/github/prs')

    await waitFor(() => expect(rows()).toHaveLength(1))
    expect(rows()[0]?.getAttribute('href')).toBe('/github/prs/137')
  })

  it('a PR row hydrates its checks glyph lazily by outcome (#664); an issue row shows none', async () => {
    const p201: GithubItem = { ...PR_137, number: 201, url: 'u201', checks: null }
    const p202: GithubItem = { ...PR_137, number: 202, url: 'u202', checks: null }
    const p203: GithubItem = { ...PR_137, number: 203, url: 'u203', checks: null }
    const pr137: GithubItem = { ...PR_137, checks: null }
    stubFetch({
      'GET /api/v1/github?limit=50': () => jsonResponse({ ...GITHUB, prs: [pr137, p201, p202, p203] }),
      'GET /api/v1/github/checks?prs=203%2C202%2C201%2C137': () =>
        jsonResponse({ available: true, checks: { 137: 'failing', 201: 'passing', 202: 'pending', 203: null } }),
    })
    renderAt('/github/prs')

    await waitFor(() => expect(rows()).toHaveLength(4))
    const glyph = (number: string) =>
      document.querySelector(`[data-slot="gh-row"][data-number="${number}"] [data-slot="gh-row-checks"]`)

    await waitFor(() => expect(glyph('137')?.getAttribute('data-checks')).toBe('failing'))
    expect(glyph('137')?.textContent).toBe('✗')
    expect(glyph('201')?.getAttribute('data-checks')).toBe('passing')
    expect(glyph('201')?.textContent).toBe('✓')
    expect(glyph('202')?.getAttribute('data-checks')).toBe('pending')
    expect(glyph('202')?.textContent).toBe('○')
    expect(glyph('203')).toBeNull()

    cleanup()
    stubFetch()
    renderAt('/github')
    await waitFor(() => expect(rows().length).toBeGreaterThan(0))
    expect(document.querySelector('[data-slot="gh-row-checks"]')).toBeNull()
  })

  it('warms the thread on row hover so opening it is instant (#664)', async () => {
    const threadRequests: string[] = []
    stubFetch()
    const origFetch = globalThis.fetch
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      if (path.startsWith('/api/v1/github/comments/')) threadRequests.push(path)
      return (origFetch as typeof fetch)(input, init as RequestInit)
    })

    renderAt('/github')
    await waitFor(() => expect(rows().length).toBeGreaterThan(0))
    await waitFor(() => expect(threadRequests.length).toBeGreaterThan(0))
    expect(threadRequests.some((p) => p === '/api/v1/github/comments/issue/139')).toBe(false)

    fireEvent.mouseEnter(document.querySelector<HTMLElement>('[data-slot="gh-row"][data-number="139"]')!)
    await waitFor(() =>
      expect(threadRequests.some((p) => p === '/api/v1/github/comments/issue/139')).toBe(true),
    )
  })

  it('shows a comment-count badge only on rows with comments (#499)', async () => {
    stubFetch()
    renderAt('/github')

    await waitFor(() => expect(rows()).toHaveLength(2))
    const badge = (number: string) =>
      document.querySelector(`[data-slot="gh-row"][data-number="${number}"] [data-slot="gh-comment-count"]`)

    expect(badge('142')?.getAttribute('data-count')).toBe('3')
    expect(badge('142')?.getAttribute('aria-label')).toBe('3 comments')
    expect(badge('142')?.textContent).toContain('3')
    expect(badge('139')).toBeNull()
  })

  it('shows the exact open count from the single fast load — no 30+ guesswork (#664)', async () => {
    const many: GithubData = {
      ...GITHUB,
      issues: Array.from({ length: 45 }, (_, i) => ({ ...ISSUE_142, number: i + 1, url: `u${i}` })),
    }
    stubFetch({
      'GET /api/v1/github?limit=50': () => jsonResponse({ ...many, issuesTotal: 45 }),
    })
    renderAt('/github')

    await waitFor(() => expect(document.querySelector('[data-slot="gh-tabs"]')).not.toBeNull())
    await waitFor(() =>
      expect(document.querySelector('[data-slot="gh-tabs"] a')?.textContent).toBe('Issues · 45'),
    )
  })

  it('a row deep link selects that item and renders its detail', async () => {
    stubFetch()
    renderAt('/github/issues/139')

    await waitFor(() => expect(detail()?.textContent).toContain('Add --json flag'))
    expect(document.querySelector('[data-slot="gh-row"][data-number="139"]')?.getAttribute('aria-current')).toBe('page')
    expect(document.querySelector('[data-slot="gh-body"]')?.textContent).toContain('(no description)')
  })

  it('an unknown number renders the honest not-found state, not a crash', async () => {
    stubFetch()
    renderAt('/github/issues/9999')

    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 2, name: 'Not found' })).toBeTruthy(),
    )
    expect(document.querySelector('[data-slot="gh-detail"]')?.textContent).toContain(
      'Search for 9999 above',
    )
  })

  it('dragging a row carries the hand-to-agent prompt as text/plain', async () => {
    stubFetch()
    renderAt('/github')
    await waitFor(() => expect(rows()).toHaveLength(2))

    const setData = vi.fn()
    fireEvent.dragStart(rows()[0]!, { dataTransfer: { setData, effectAllowed: 'none' } })
    expect(setData).toHaveBeenCalledWith(
      'text/plain',
      expect.stringContaining('Fix GitHub issue #142: Login form drops session on refresh'),
    )
    expect(setData.mock.calls[0]?.[1]).toContain(ISSUE_142.url)
  })
})
