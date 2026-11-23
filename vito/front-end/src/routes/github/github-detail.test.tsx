import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { PR_137, THREAD } from './github-test-fixtures'
import { jsonResponse, stubFetch } from './github-test-harness'
import { detail, installGithubHooks, renderAt } from './github-test-ui'

installGithubHooks()

it('/github/prs/:n/changes renders PR-only file review navigation and completeness', async () => {
  stubFetch()
  renderAt('/github/prs/137/changes')
  expect(await screen.findByText('2 changed files')).not.toBeNull()
  expect(screen.getByRole('navigation', { name: 'Pull request detail' }).textContent).toContain('ConversationChanges')
  expect(screen.getByRole('status').textContent).toContain('One patch was omitted.')
  expect(screen.getByLabelText('Next file').hasAttribute('disabled')).toBe(false)
  const listed = [...document.querySelectorAll('ul button')].map((button) => [button.textContent, button.getAttribute('title')])
  expect(listed).toContainEqual([expect.stringContaining('src/new.ts'), 'src/new.ts'])

})


/** A run record carrying only what reference resolution reads. */
function refRun(id: string, createdAt: string, over: Record<string, unknown> = {}) {
  return {
    id,
    title: `Task ${id}`,
    workflow: 'quick-task',
    task: 't',
    status: 'done',
    createdAt,
    tokensUsed: 0,
    archived: false,
    steps: [],
    ...over,
  }
}

function relatedFetch(runs: unknown[]) {
  const github = { ...health(['claude']), repo: { root: '/repo', branch: 'main', remote: 'https://github.com/acme/demo.git' }, forge: { kind: 'github' } }
  stubFetch({
    'GET /api/v1/runs': () => jsonResponse(runs),
    'GET /api/v1/health': () => jsonResponse(github),
  })
}

const relatedRows = () => [...document.querySelectorAll<HTMLAnchorElement>('[data-slot="gh-related-task"]')]

describe('Related tasks (#1048)', () => {
  it('lists active and archived issue tasks newest first, linking each, and skips foreign repos', async () => {
    relatedFetch([
      refRun('old', '2026-07-01T08:00:00.000Z', { archived: true, markerRefs: { issue: 142 } }),
      refRun('new', '2026-07-03T08:00:00.000Z', { referencedIssueUrl: 'https://github.com/acme/demo/issues/142' }),
      refRun('foreign', '2026-07-04T08:00:00.000Z', { referencedIssueUrl: 'https://github.com/other/repo/issues/142' }),
      refRun('other-number', '2026-07-05T08:00:00.000Z', { markerRefs: { issue: 7 } }),
    ])
    renderAt('/github/issues/142')
    await waitFor(() => expect(relatedRows()).toHaveLength(2))
    expect(relatedRows().map((a) => a.getAttribute('href'))).toEqual(['/tasks/new', '/tasks/old'])
    expect(relatedRows()[1]!.textContent).toContain('archived')
  })

  it('shows PR tasks (created and about) on both Conversation and Changes', async () => {
    relatedFetch([
      refRun('created', '2026-07-02T08:00:00.000Z', { pullRequestUrl: 'https://github.com/acme/demo/pull/137' }),
      refRun('about', '2026-07-03T08:00:00.000Z', { referencedPullRequestUrl: 'https://github.com/acme/demo/pull/137' }),
      refRun('issue-subject', '2026-07-04T08:00:00.000Z', {
        markerRefs: { issue: 142 },
        referencedPullRequestUrl: 'https://github.com/acme/demo/pull/137',
      }),
    ])
    renderAt('/github/prs/137')
    await waitFor(() => expect(relatedRows()).toHaveLength(2))
    expect(relatedRows().map((a) => a.getAttribute('href'))).toEqual(['/tasks/about', '/tasks/created'])
    cleanup()
    relatedFetch([refRun('created', '2026-07-02T08:00:00.000Z', { pullRequestUrl: 'https://github.com/acme/demo/pull/137' })])
    renderAt('/github/prs/137/changes')
    await waitFor(() => expect(relatedRows()).toHaveLength(1))
  })

  it('says so when no task references the item', async () => {
    relatedFetch([refRun('x', '2026-07-02T08:00:00.000Z', { markerRefs: { issue: 7 } })])
    renderAt('/github/issues/142')
    expect((await screen.findByText(/No retained tasks/)).textContent).toContain('reference this')
  })
})

describe('the GitHub detail pane', () => {
  it('a PR renders the meta line, ± stat, label chips and the checks badge', async () => {
    stubFetch()
    renderAt('/github/prs/137')

    await waitFor(() => expect(detail()).not.toBeNull())
    const meta = document.querySelector('[data-slot="gh-meta"]')?.textContent ?? ''
    expect(meta).toContain('#137')
    expect(meta).toContain('pull request')
    expect(meta).toContain('opened by grace')
    const detailCount = document.querySelector('[data-slot="gh-meta"] [data-slot="gh-comment-count"]')
    expect(detailCount?.getAttribute('data-count')).toBe('1')
    expect(detailCount?.getAttribute('aria-label')).toBe('1 comment')
    expect(document.querySelector('[data-slot="gh-diffstat"]')?.textContent).toBe('+120 −30')
    expect(document.querySelector('[data-slot="gh-open-link"]')?.getAttribute('href')).toBe(PR_137.url)

    expect(document.querySelector('[data-slot="gh-label"]')?.textContent).toBe('perf')
    const checks = document.querySelector('[data-slot="gh-checks"]')
    expect(checks?.getAttribute('data-checks')).toBe('failing')
    expect(checks?.textContent).toContain('checks failing')
  })

  it('the checks badge links to the PR checks tab on GitHub, open in a new tab (#415)', async () => {
    stubFetch()
    renderAt('/github/prs/137')

    await waitFor(() => expect(detail()).not.toBeNull())
    const checks = document.querySelector('[data-slot="gh-checks"]')
    expect(checks?.tagName).toBe('A')
    expect(checks?.getAttribute('href')).toBe(`${PR_137.url}/checks`)
    expect(checks?.getAttribute('target')).toBe('_blank')
    expect(checks?.getAttribute('rel')).toBe('noopener noreferrer')
  })

  it('hydrates the selected PR body and diffstat without changing the list row', async () => {
    stubFetch({
      'GET /api/v1/github/comments/pr/137': () => jsonResponse({
        ...THREAD,
        detail: { body: 'Hydrated PR description', additions: 240, deletions: 12 },
      }),
    })
    renderAt('/github/prs/137')

    await waitFor(() => expect(document.querySelector('[data-slot="gh-body"]')?.textContent).toContain('Hydrated PR description'))
    expect(document.querySelector('[data-slot="gh-diffstat"]')?.textContent).toBe('+240 −12')
  })

  it('renders the issue body through the markdown pipeline', async () => {
    stubFetch()
    renderAt('/github/issues/142')

    await waitFor(() =>
      expect(document.querySelector('[data-slot="gh-body"]')?.textContent).toContain(
        'Repro: log in, hit reload',
      ),
    )
  })

  it('shows authoritative merge state and requires confirmation before mutation', async () => {
    const sent = stubFetch({
      'GET /api/v1/github/prs/137/merge-state': () => jsonResponse({
        available: true,
        mergeState: {
          number: 137,
          title: PR_137.title,
          url: PR_137.url,
          state: 'open',
          isDraft: false,
          headRef: 'feat/sse',
          baseRef: 'main',
          headSha: '0123456789abcdef0123456789abcdef01234567',
          mergeable: 'mergeable',
          reviewDecision: 'approved',
          checks: [{ name: 'test', state: 'passing', required: true, url: 'https://example.com/check' }],
          checksTier: 'detailed',
          methods: ['squash', 'rebase'],
          defaultMethod: 'squash',
          eligibility: 'ready',
          blockers: [],
          canMerge: true,
          canOverride: false,
        },
      }),
      'GET /api/v1/github/prs/137/merge-state?refresh=1': () => jsonResponse({
        available: true,
        mergeState: {
          number: 137,
          title: PR_137.title,
          url: PR_137.url,
          state: 'open',
          isDraft: false,
          headRef: 'feat/sse',
          baseRef: 'main',
          headSha: '0123456789abcdef0123456789abcdef01234567',
          mergeable: 'mergeable',
          reviewDecision: 'approved',
          checks: [],
          checksTier: 'detailed',
          methods: ['squash'],
          defaultMethod: 'squash',
          eligibility: 'ready',
          blockers: [],
          canMerge: true,
          canOverride: false,
        },
      }),
      'POST /api/v1/github/prs/137/merge': () => jsonResponse({
        merged: true,
        number: 137,
        url: PR_137.url,
        method: 'squash',
      }),
    })
    renderAt('/github/prs/137')

    await waitFor(() => expect(document.querySelector('[data-slot="gh-merge-box"]')?.textContent).toContain('Ready to merge'))
    expect(document.querySelectorAll('[data-slot="gh-merge-status-passing"]')).toHaveLength(3)
    expect(document.querySelector('select')).toBeNull()
    expect(screen.getByRole('combobox', { name: 'Merge method' }).textContent).toContain('Squash and merge')
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    await waitFor(() => expect(sent.some((request) => request.path.endsWith('merge-state?refresh=1'))).toBe(true))
    fireEvent.click(screen.getByRole('button', { name: 'Squash and merge' }))
    expect(sent.some((request) => request.method === 'POST')).toBe(false)
    expect(await screen.findByText(/This will merge/)).toBeTruthy()
    fireEvent.click(within(document.querySelector('[data-slot="gh-merge-confirm"]')!).getByRole('button', { name: 'Squash and merge' }))
    await waitFor(() => expect(sent.find((request) => request.method === 'POST')?.body).toEqual({
      method: 'squash',
      expectedHeadSha: '0123456789abcdef0123456789abcdef01234567',
    }))
  })
})
