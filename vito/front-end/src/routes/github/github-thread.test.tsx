import { screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { GithubCommentsData } from '@open-mercato/cezar-api-client'
import { COMMENT_IMAGE, COMMENT_TEXT, ISSUE_142, REVIEW_CHANGES } from './github-test-fixtures'
import { jsonResponse, stubFetch } from './github-test-harness'
import { detail, installGithubHooks, renderAt } from './github-test-ui'

installGithubHooks()

describe('the comment thread', () => {
  const thread = (kind: 'issue' | 'pr', n: number, data: GithubCommentsData) => ({
    [`GET /api/v1/github/comments/${kind}/${n}`]: () => jsonResponse(data),
  })

  const threadSection = () => document.querySelector('[data-slot="gh-thread"]')

  const entries = () => [...document.querySelectorAll<HTMLElement>('[data-slot="gh-thread-entry"]')]

  it('renders an "Activity · N comments" section with each body through the markdown pipeline', async () => {
    stubFetch(thread('issue', 142, { available: true, comments: [COMMENT_TEXT, COMMENT_IMAGE] }))
    renderAt('/github/issues/142')

    await waitFor(() => expect(threadSection()).not.toBeNull())
    expect(document.querySelector('[data-slot="gh-thread-header"]')?.textContent).toBe(
      'Activity · 2 comments',
    )
    expect(entries()).toHaveLength(2)
    expect(entries()[0]?.textContent).toContain('maya')
    expect(entries()[0]?.querySelector('[data-slot="gh-thread-body"]')?.textContent).toContain(
      'Confirmed on my end too',
    )
  })

  it('renders an image comment as an <img> through the shared Markdown component', async () => {
    stubFetch(thread('issue', 142, { available: true, comments: [COMMENT_IMAGE] }))
    renderAt('/github/issues/142')

    await waitFor(() => expect(threadSection()).not.toBeNull())
    const img = document.querySelector<HTMLImageElement>('[data-slot="gh-thread-body"] img')
    expect(img?.getAttribute('src')).toBe('https://example.com/shot.png')
  })

  it.each(['issue', 'pr'] as const)('loads private %s body and comment images through the authenticated API without changing link policy', async (kind) => {
    const url = 'https://github.com/user-attachments/assets/12345678-1234-1234-1234-123456789abc'
    const content = `![Markdown shot](${url})\n\n<img src="${url}" alt="HTML shot" width="200" />\n\n[local](/tmp/private.txt)`
    const number = kind === 'issue' ? 142 : 137
    stubFetch(thread(kind, number, { available: true, detail: { body: content }, comments: [{ ...COMMENT_TEXT, body: content }] }))
    const base = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input).endsWith('/github/asset')) {
        expect(init?.credentials).toBe('include')
        expect(init?.method).toBe('POST')
        expect(JSON.parse(String(init?.body))).toEqual({ url })
        return new Response(JSON.stringify({ available: true, dataUrl: 'data:image/png;base64,aGVsbG8=' }), { headers: { 'Content-Type': 'application/json' } })
      }
      return base(input, init)
    })
    renderAt(`/github/${kind === 'issue' ? 'issues' : 'prs'}/${number}`)
    await waitFor(() => expect(document.querySelectorAll('img[src="data:image/png;base64,aGVsbG8="]')).toHaveLength(4))
    expect(document.querySelector(`img[src="${url}"]`)).toBeNull()
    expect(document.querySelector('a[href="/tmp/private.txt"]')).toBeNull()
    expect(document.querySelector('[data-local-only-link]')).not.toBeNull()
  })

  it('shows an unavailable attachment without retrying a private URL directly', async () => {
    const url = 'https://github.com/user-attachments/assets/12345678-1234-1234-1234-123456789abc'
    stubFetch(thread('issue', 142, { available: true, comments: [{ ...COMMENT_TEXT, body: `![Private screenshot](${url})` }] }))
    const base = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation(async (input, init) => String(input).endsWith('/github/asset')
      ? new Response(JSON.stringify({ available: false }), { headers: { 'Content-Type': 'application/json' } }) : base(input, init))
    renderAt('/github/issues/142')
    await waitFor(() => expect(screen.getByRole('img', { name: 'Private screenshot' }).textContent).toContain('unavailable'))
    expect(document.querySelector(`img[src="${url}"]`)).toBeNull()
  })

  it('renders nothing when BOTH streams are empty — the count badge already said so', async () => {
    stubFetch(thread('issue', 139, { available: true, comments: [], events: [] }))
    renderAt('/github/issues/139')

    await waitFor(() => expect(detail()?.textContent).toContain('Add --json flag'))
    expect(threadSection()).toBeNull()
    expect(document.querySelector('[data-slot="gh-thread-error"]')).toBeNull()
  })

  it('shows a one-line reason + open-on-GitHub link when the thread is unavailable', async () => {
    stubFetch(thread('issue', 142, { available: false, reason: 'gh not installed', comments: [] }))
    renderAt('/github/issues/142')

    await waitFor(() => expect(document.querySelector('[data-slot="gh-thread-error"]')).not.toBeNull())
    const error = document.querySelector('[data-slot="gh-thread-error"]')!
    expect(error.textContent).toContain('gh not installed')
    expect(error.querySelector('a')?.getAttribute('href')).toBe(ISSUE_142.url)
  })

  it('renders a review entry with a state chip (green/red tone tables)', async () => {
    stubFetch(thread('pr', 137, { available: true, comments: [COMMENT_TEXT, REVIEW_CHANGES] }))
    renderAt('/github/prs/137')

    await waitFor(() => expect(entries()).toHaveLength(2))
    const review = document.querySelector('[data-slot="gh-thread-entry"][data-kind="review"]')
    const chip = review?.querySelector('[data-slot="gh-review-chip"]')
    expect(chip?.getAttribute('data-review-state')).toBe('changes_requested')
    expect(chip?.textContent).toBe('changes requested')
    expect(chip?.className).toContain('text-danger')
  })

  it('uses the real avatar when present and a letter fallback when absent', async () => {
    stubFetch(thread('issue', 142, { available: true, comments: [COMMENT_TEXT, COMMENT_IMAGE] }))
    renderAt('/github/issues/142')

    await waitFor(() => expect(entries()).toHaveLength(2))
    expect(entries()[0]?.querySelector('[data-slot="gh-avatar"]')?.getAttribute('src')).toBe(
      COMMENT_TEXT.avatarUrl,
    )
    const fallback = entries()[1]?.querySelector('[data-slot="gh-avatar-fallback"]')
    expect(fallback).not.toBeNull()
    expect(fallback?.textContent).toBe('n')
  })
})
