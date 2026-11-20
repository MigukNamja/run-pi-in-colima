import { act, fireEvent, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import type { GithubItem } from '@open-mercato/cezar-api-client'

import { GITHUB, PR_137 } from './github-test-fixtures'
import { jsonResponse, stubFetch } from './github-test-harness'
import { installGithubHooks, renderAt, rows } from './github-test-ui'

installGithubHooks()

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

  it('finds a merged PR the open list never contained — the bug in #730', async () => {
    const sent = stubFetch({
      'GET /api/v1/github/search?kind=pr&q=4507': () =>
        jsonResponse({ available: true, items: [MERGED_PR] }),
    })
    renderAt('/github/prs')
    await waitFor(() => expect(rows()).toHaveLength(1))

    fireEvent.change(searchBox(), { target: { value: '4507' } })

    await waitFor(() => expect(hits()).not.toBeNull(), { timeout: 3000 })
    expect(hits()?.textContent).toContain('reconcile payment-session amount')
    expect(hits()?.textContent).toContain('Found on GitHub')
    expect(sent.some((r) => r.path === '/api/v1/github/search?kind=pr&q=4507')).toBe(true)
  })

  it('stops rendering hits once the local filter matches the query again (#856)', async () => {
    const PR_200: GithubItem = {
      kind: 'pr',
      number: 200,
      title: 'Docs pass',
      author: 'lin',
      createdAt: '2026-07-12T08:00:00.000Z',
      labels: ['docs'],
      body: '',
      url: 'https://github.com/acme/demo/pull/200',
      comments: 0,
      isDraft: false,
      checks: null,
    }
    const MERGED_STREAM: GithubItem = { ...MERGED_PR, title: 'Stream reconcile' }

    const sent = stubFetch({
      'GET /api/v1/github?limit=50': () => jsonResponse({ ...GITHUB, prs: [PR_137, PR_200] }),
      'GET /api/v1/github/search?kind=pr&q=Stream': () =>
        jsonResponse({ available: true, items: [PR_137, MERGED_STREAM] }),
    })
    renderAt('/github/prs')
    await waitFor(() => expect(rows()).toHaveLength(2))

    fireEvent.click(document.querySelector<HTMLElement>('[data-slot="gh-label-filter"]')!)
    const docsOption = await waitFor(() =>
      [...document.querySelectorAll<HTMLElement>('[cmdk-item]')].find(
        (el) => el.textContent?.trim() === 'docs',
      )!,
    )
    fireEvent.click(docsOption)
    await waitFor(() => expect(rows()).toHaveLength(1))

    fireEvent.change(searchBox(), { target: { value: 'Stream' } })
    await waitFor(
      () =>
        expect(sent.some((r) => r.path === '/api/v1/github/search?kind=pr&q=Stream')).toBe(true),
      { timeout: 3000 },
    )
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100))
    })

    const clearOption = [...document.querySelectorAll<HTMLElement>('[cmdk-item]')].find((el) =>
      el.textContent?.startsWith('Clear'),
    )!
    fireEvent.click(clearOption)

    await waitFor(() => expect(document.querySelector('[data-slot="gh-rows"]')).not.toBeNull())
    const numbersIn = (slot: string) =>
      [...document.querySelectorAll<HTMLElement>(`[data-slot="${slot}"] [data-slot="gh-row"]`)].map(
        (row) => row.dataset.number,
      )
    expect(numbersIn('gh-rows')).toEqual(['137'])
    const listed = new Set(numbersIn('gh-rows'))
    expect(numbersIn('gh-search-hits').filter((n) => listed.has(n))).toEqual([])
    expect(document.querySelector('[data-slot="gh-search-hits"]')).toBeNull()
  })

  it('never repeats a listed item under "Found on GitHub" mid-debounce either (#856)', async () => {
    const MERGED_STREAM: GithubItem = { ...MERGED_PR, title: 'Stream reconcile' }
    stubFetch({
      'GET /api/v1/github/search?kind=pr&q=4507': () =>
        jsonResponse({ available: true, items: [PR_137, MERGED_STREAM] }),
    })
    renderAt('/github/prs')
    await waitFor(() => expect(rows()).toHaveLength(1))

    fireEvent.change(searchBox(), { target: { value: '4507' } })
    await waitFor(() => expect(hits()).not.toBeNull(), { timeout: 3000 })

    fireEvent.change(searchBox(), { target: { value: 'Stream' } })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50))
    })

    const numbers = rows().map((row) => row.dataset.number)
    expect(numbers).toEqual([...new Set(numbers)])
    expect(numbers).toContain('137')
  })

  it('does not claim "open, closed or merged" when no query ever reached the forge', async () => {
    const PR_200: GithubItem = {
      kind: 'pr',
      number: 200,
      title: 'Docs pass',
      author: 'lin',
      createdAt: '2026-07-12T08:00:00.000Z',
      labels: ['docs'],
      body: '',
      url: 'https://github.com/acme/demo/pull/200',
      comments: 0,
      isDraft: false,
      checks: null,
    }
    const sent = stubFetch({
      'GET /api/v1/github?limit=50': () => jsonResponse({ ...GITHUB, prs: [PR_137, PR_200] }),
    })
    renderAt('/github/prs')
    await waitFor(() => expect(rows()).toHaveLength(2))

    fireEvent.click(document.querySelector<HTMLElement>('[data-slot="gh-label-filter"]')!)
    for (const name of ['docs', 'perf']) {
      const option = await waitFor(() =>
        [...document.querySelectorAll<HTMLElement>('[cmdk-item]')].find(
          (el) => el.textContent?.trim() === name,
        )!,
      )
      fireEvent.click(option)
    }

    await waitFor(() => expect(rows()).toHaveLength(0))
    const verdict = document.querySelector('[data-slot="gh-empty"]')?.textContent ?? ''
    expect(verdict).toContain('No open pull requests match your filter')
    expect(verdict).not.toContain('open, closed or merged')
    expect(sent.some((r) => r.path.includes('/github/search'))).toBe(false)
  })

  it('says the search failed when the REQUEST failed, not just when the driver degraded', async () => {
    const overLong = 'x'.repeat(300)
    stubFetch({
      [`GET /api/v1/github/search?kind=pr&q=${overLong}`]: () =>
        jsonResponse({ error: 'invalid search query' }, 400),
    })
    renderAt('/github/prs')
    await waitFor(() => expect(rows()).toHaveLength(1))

    fireEvent.change(searchBox(), { target: { value: overLong } })

    await waitFor(
      () => {
        const verdict = document.querySelector('[data-slot="gh-empty"]')?.textContent ?? ''
        expect(verdict).toContain('GitHub could not be searched')
        expect(verdict).not.toContain('open, closed or merged')
      },
      { timeout: 3000 },
    )
  })
})
