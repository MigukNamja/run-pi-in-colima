import { fireEvent, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import type { GithubCommentsData } from '@open-mercato/cezar-api-client'

import { COMMENT_TEXT, GITHUB, ISSUE_142, THREAD } from './github-test-fixtures'
import { jsonResponse, stubFetch } from './github-test-harness'
import { installGithubHooks, renderAt } from './github-test-ui'

installGithubHooks()

describe('the comment thread', () => {
  const thread = (kind: 'issue' | 'pr', n: number, data: GithubCommentsData) => ({
    [`GET /api/v1/github/comments/${kind}/${n}`]: () => jsonResponse(data),
  })
  const threadSection = () => document.querySelector('[data-slot="gh-thread"]')
  const entries = () => [...document.querySelectorAll<HTMLElement>('[data-slot="gh-thread-entry"]')]

  const events = () => [...document.querySelectorAll<HTMLElement>('[data-slot="gh-event-row"]')]
  const SHA = 'abc1234' + 'f'.repeat(33)
  const EVT = {
    committed: {
      id: `evt-${SHA}`, kind: 'committed' as const, actor: 'Ada Lovelace',
      createdAt: '2026-01-02T00:00:00Z', sha: SHA, message: 'bound the timeline page loop',
    },
    labeled: {
      id: 'evt-1', kind: 'labeled' as const, actor: 'octocat',
      createdAt: '2026-01-03T00:00:00Z', label: { name: 'bug', color: 'd73a4a' },
    },
    merged: { id: 'evt-2', kind: 'merged' as const, actor: 'octocat', createdAt: '2026-01-04T00:00:00Z' },
    crossRef: {
      id: 'evt-3', kind: 'cross-referenced' as const, actor: 'octocat',
      createdAt: '2026-01-05T00:00:00Z', refNumber: 520, refTitle: 'Sibling work',
      refIsPr: true, url: 'https://github.com/o/r/pull/520',
    },
  }

  it.each([
    ['passing', '✓', 'text-success'],
    ['failing', '✗', 'text-danger'],
    ['pending', '○', 'text-muted-foreground'],
  ])('renders the %s CI glyph on a commit row', async (state, glyph, tone) => {
    stubFetch(thread('pr', 137, {
      available: true, comments: [],
      events: [{ ...EVT.committed, checks: state as 'passing' | 'failing' | 'pending' }],
    }))
    renderAt('/github/prs/137')

    await waitFor(() => expect(events()).toHaveLength(1))
    const badge = document.querySelector<HTMLElement>('[data-slot="gh-commit-checks"]')
    expect(badge?.getAttribute('data-checks')).toBe(state)
    expect(badge?.textContent).toBe(glyph)
    expect(badge?.className).toContain(tone)
  })

  it('renders no glyph when checks is null AND when it is absent', async () => {
    stubFetch(thread('pr', 137, {
      available: true, comments: [],
      events: [
        { ...EVT.committed, id: 'evt-null', actor: 'Ada Lovelace', checks: null },
        { ...EVT.committed, id: 'evt-absent', actor: 'Grace Hopper' },
      ],
    }))
    renderAt('/github/prs/137')

    await waitFor(() => expect(events()).toHaveLength(2))
    expect(document.querySelectorAll('[data-slot="gh-commit-checks"]')).toHaveLength(0)
  })

  it('collapses a run of consecutive commits by one author, and expands on click', async () => {
    const commit = (n: number, actor = 'Ada Lovelace') => ({
      id: `evt-c${n}`, kind: 'committed' as const, actor,
      createdAt: `2026-01-0${n}T00:00:00Z`, sha: String(n).repeat(40).slice(0, 40),
      message: `commit number ${n}`, checks: 'passing' as const,
    })
    stubFetch(thread('pr', 137, {
      available: true, comments: [],
      events: [commit(1), commit(2), commit(3)],
    }))
    renderAt('/github/prs/137')

    const group = () => document.querySelector<HTMLElement>('[data-slot="gh-commit-group"]')
    await waitFor(() => expect(group()).not.toBeNull())

    expect(group()?.dataset.open).toBe('false')
    expect(group()?.textContent).toContain('added 3 commits')
    expect(group()?.querySelector('button')?.getAttribute('aria-expanded')).toBe('false')
    expect(events()).toHaveLength(0)

    fireEvent.click(group()!.querySelector('button')!)

    await waitFor(() => expect(events()).toHaveLength(3))
    expect(group()?.querySelector('button')?.getAttribute('aria-expanded')).toBe('true')
    expect(events()[0]?.textContent).toContain('commit number 1')
    expect(events()[2]?.textContent).toContain('commit number 3')
    expect(document.querySelectorAll('[data-slot="gh-commit-checks"]')).toHaveLength(3)
  })

  it('does not group a lone commit into a "1 commit" expander', async () => {
    stubFetch(thread('pr', 137, { available: true, comments: [], events: [EVT.committed] }))
    renderAt('/github/prs/137')

    await waitFor(() => expect(events()).toHaveLength(1))
    expect(document.querySelector('[data-slot="gh-commit-group"]')).toBeNull()
  })

  it('sends refresh=1 for the OPEN THREAD when the tab is manually refreshed', async () => {
    const threadRequests: string[] = []
    const sent = stubFetch({
      'GET /api/v1/github?refresh=1': () => jsonResponse(GITHUB),
    })
    const origFetch = globalThis.fetch
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      if (path.startsWith('/api/v1/github/comments/')) threadRequests.push(path)
      return (origFetch as typeof fetch)(input, init as RequestInit)
    })

    renderAt('/github/issues/142')
    await waitFor(() => expect(threadRequests.length).toBe(1))
    expect(threadRequests[0]).toBe('/api/v1/github/comments/issue/142')

    fireEvent.click(document.querySelector<HTMLElement>('[data-slot="gh-refresh"]')!)

    await waitFor(() =>
      expect(threadRequests.some((p) => p === '/api/v1/github/comments/issue/142?refresh=1')).toBe(true),
    )
    expect(sent.length).toBeGreaterThan(0)
  })

  it('shows a truncation row linking to GitHub when the thread was trimmed', async () => {
    stubFetch(thread('issue', 142, { available: true, comments: [COMMENT_TEXT], truncated: true }))
    renderAt('/github/issues/142')

    await waitFor(() => expect(threadSection()).not.toBeNull())
    const trunc = document.querySelector('[data-slot="gh-thread-truncated"]')
    expect(trunc?.textContent).toContain('thread truncated')
    expect(trunc?.getAttribute('href')).toBe(ISSUE_142.url)
  })
})
