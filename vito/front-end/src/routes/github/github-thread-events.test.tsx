import { fireEvent, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import type { GithubCommentsData } from '@open-mercato/cezar-api-client'

import { COMMENT_TEXT, GITHUB } from './github-test-fixtures'
import { jsonResponse, stubFetch } from './github-test-harness'
import { installGithubHooks, renderAt, rows } from './github-test-ui'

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

  it('renders a row per event kind, each carrying data-kind for keying', async () => {
    stubFetch(thread('pr', 137, {
      available: true, comments: [],
      events: [
        EVT.committed, EVT.labeled, EVT.merged, EVT.crossRef,
        { id: 'evt-4', kind: 'assigned', actor: 'octocat', createdAt: '2026-01-06T00:00:00Z', subject: 'maya' },
        { id: 'evt-5', kind: 'renamed', actor: 'octocat', createdAt: '2026-01-07T00:00:00Z', subject: 'A better title' },
        { id: 'evt-6', kind: 'head_ref_force_pushed', actor: 'octocat', createdAt: '2026-01-08T00:00:00Z' },
        { id: 'evt-7', kind: 'closed', actor: 'octocat', createdAt: '2026-01-09T00:00:00Z' },
      ],
    }))
    renderAt('/github/prs/137')

    await waitFor(() => expect(events()).toHaveLength(8))
    expect(events().map((e) => e.dataset.kind)).toEqual([
      'committed', 'labeled', 'merged', 'cross-referenced',
      'assigned', 'renamed', 'head_ref_force_pushed', 'closed',
    ])
    expect(events()[0]?.textContent).toContain('Ada Lovelace')
    expect(events()[0]?.textContent).toContain('abc1234')
    expect(events()[0]?.textContent).toContain('bound the timeline page loop')
    expect(events()[2]?.textContent).toContain('merged this')
    expect(events()[3]?.textContent).toContain('#520')
    expect(events()[4]?.textContent).toContain('assigned maya')
    expect(events()[5]?.textContent).toContain('renamed this to A better title')
    expect(events()[6]?.textContent).toContain('force-pushed')
  })

  it('renders a PR with events but ZERO comments — the motivating case', async () => {
    stubFetch(thread('pr', 137, { available: true, comments: [], events: [EVT.committed, EVT.merged] }))
    renderAt('/github/prs/137')

    await waitFor(() => expect(threadSection()).not.toBeNull())
    expect(events()).toHaveLength(2)
    expect(entries()).toHaveLength(0)
    expect(document.querySelector('[data-slot="gh-thread-header"]')?.textContent).toBe(
      'Activity · 0 comments',
    )
  })

  it('interleaves comments and events chronologically', async () => {
    stubFetch(thread('pr', 137, {
      available: true,
      comments: [{ ...COMMENT_TEXT, createdAt: '2026-01-03T12:00:00Z' }],
      events: [
        { ...EVT.committed, createdAt: '2026-01-02T00:00:00Z' },
        { ...EVT.merged, createdAt: '2026-01-04T00:00:00Z' },
      ],
    }))
    renderAt('/github/prs/137')

    await waitFor(() => expect(events()).toHaveLength(2))
    const rows = [...document.querySelectorAll('[data-slot="gh-thread-entry"], [data-slot="gh-event-row"]')]
    expect(rows.map((r) => (r as HTMLElement).dataset.slot ?? r.getAttribute('data-slot'))).toEqual([
      'gh-event-row', 'gh-thread-entry', 'gh-event-row',
    ])
  })

  it('sends refresh=1 on the BARE /github route too, where no :n is in the URL', async () => {
    const threadRequests: string[] = []
    stubFetch({ 'GET /api/v1/github?refresh=1': () => jsonResponse(GITHUB) })
    const origFetch = globalThis.fetch
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      if (path.startsWith('/api/v1/github/comments/')) threadRequests.push(path)
      return (origFetch as typeof fetch)(input, init as RequestInit)
    })

    renderAt('/github')
    await waitFor(() => expect(threadRequests.length).toBe(1))

    fireEvent.click(document.querySelector<HTMLElement>('[data-slot="gh-refresh"]')!)

    await waitFor(() => expect(threadRequests.some((p) => p.includes('refresh=1'))).toBe(true))
  })

  it('does not blank the open thread while refreshing it', async () => {
    stubFetch({ 'GET /api/v1/github?refresh=1': () => jsonResponse(GITHUB) })
    renderAt('/github/issues/142')

    await waitFor(() => expect(document.querySelector('[data-slot="gh-thread"]')).not.toBeNull())

    fireEvent.click(document.querySelector<HTMLElement>('[data-slot="gh-refresh"]')!)

    await waitFor(() => expect(document.querySelector('[data-slot="gh-thread"]')).not.toBeNull())
    expect(document.querySelector('[data-slot="gh-thread-loading"]')).toBeNull()
  })

  it('orders a comment and an event made in the SAME second by their true order', async () => {
    stubFetch(thread('pr', 137, {
      available: true,
      comments: [{ ...COMMENT_TEXT, createdAt: '2026-01-03T10:00:00Z' }],
      events: [{ ...EVT.merged, createdAt: '2026-01-03T10:00:00.000Z' }],
    }))
    renderAt('/github/prs/137')

    await waitFor(() => expect(events()).toHaveLength(1))
    const rows = [...document.querySelectorAll('[data-slot="gh-thread-entry"], [data-slot="gh-event-row"]')]
    expect(rows[0]?.getAttribute('data-slot')).toBe('gh-thread-entry')
  })

  it('does not let an unparseable timestamp scramble the order', async () => {
    stubFetch(thread('pr', 137, {
      available: true,
      comments: [
        { ...COMMENT_TEXT, id: 91, createdAt: '' },
        { ...COMMENT_TEXT, id: 92, createdAt: '2026-01-03T00:00:00Z' },
      ],
      events: [{ ...EVT.merged, createdAt: '2026-01-02T00:00:00Z' }],
    }))
    renderAt('/github/prs/137')

    await waitFor(() => expect(entries()).toHaveLength(2))
    const rows = [...document.querySelectorAll('[data-slot="gh-thread-entry"], [data-slot="gh-event-row"]')]
    expect(rows.map((r) => r.getAttribute('data-slot'))).toEqual([
      'gh-thread-entry', 'gh-event-row', 'gh-thread-entry',
    ])
  })

  it('tints a label chip from the event colour', async () => {
    stubFetch(thread('pr', 137, { available: true, comments: [], events: [EVT.labeled] }))
    renderAt('/github/prs/137')

    await waitFor(() => expect(events()).toHaveLength(1))
    const chip = document.querySelector<HTMLElement>('[data-slot="gh-event-label"]')
    expect(chip?.textContent).toBe('bug')
    expect(chip?.style.borderColor).not.toBe('')
  })

  it('links a cross-reference out to the referenced thread', async () => {
    stubFetch(thread('pr', 137, { available: true, comments: [], events: [EVT.crossRef] }))
    renderAt('/github/prs/137')

    await waitFor(() => expect(events()).toHaveLength(1))
    expect(events()[0]?.querySelector('a')?.getAttribute('href')).toBe('https://github.com/o/r/pull/520')
  })

  it('renders comments unchanged when the server sent no events at all', async () => {
    stubFetch(thread('issue', 142, { available: true, comments: [COMMENT_TEXT] }))
    renderAt('/github/issues/142')

    await waitFor(() => expect(entries()).toHaveLength(1))
    expect(events()).toHaveLength(0)
    expect(threadSection()).not.toBeNull()
  })
})
