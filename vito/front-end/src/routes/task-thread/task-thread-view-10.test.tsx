import { act, cleanup, fireEvent, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ProjectScopeProvider } from '@/api/project-scope-context'
import { queryKeys } from '@/api/queries'
import { resetToasts } from '@/components/ui/toaster'

import { ThreadView } from './task-thread'
import { reduceThread } from './thread-state'
import { EVENTS, line, renderView, run } from './task-thread-test-helpers'

afterEach(() => {
  act(() => resetToasts())
  cleanup()
  vi.unstubAllGlobals()
})

describe('ThreadView', () => {
  /**
   * #526 at the surface the user actually reported: run `6ab44452` (`om-prepare-issue`) created
   * issue #524, declared `CEZ:ISSUE` and no `CEZ:PR`, and had one incidental PR (#454) scraped
   * out of its duplicate-search output. The footer linked #454 and never linked #524. Asserting
   * on the rendered anchors — not just the helpers — is what makes deleting or miswiring the
   * JSX fail.
   */
  it('an issue-subject closed run SYNTHESIZES its issue link from the project repo (#526)', async () => {
    renderView(
      <ThreadView
        run={run('done', {
          issueNumber: 524,
          markerRefs: { issue: 524 },
          referencedPullRequestUrl: 'https://github.com/open-mercato/cezar/pull/454',
          referencedPrCandidates: ['https://github.com/open-mercato/cezar/pull/454'],
        })}
        thread={reduceThread(EVENTS)}
      />,
      undefined,
      { repo: { root: '/repo', branch: 'main', remote: 'git@github.com:open-mercato/cezar.git' } },
    )
    await waitFor(() => {
      expect(document.querySelector('[data-slot="issue-link"]')).not.toBeNull()
    })
    const footer = document.querySelector('[data-slot="thread-footer"]')
    expect(footer?.querySelector('[data-slot="issue-link"]')?.getAttribute('href')).toBe(
      'https://github.com/open-mercato/cezar/issues/524',
    )
    expect(footer?.querySelector('[data-slot="issue-link"]')?.textContent).toContain('Issue')
    expect(footer?.querySelector('[data-slot="pr-link"]')).toBeNull()
  })

  /**
   * `/health` is workspace-level — the server builds it from the BOOT project's root whatever
   * the URL is scoped to. So a task belonging to another registered project must synthesize
   * nothing: a link built from the boot project's remote would name a completely different
   * repository, which is #526's defect wearing a different hat.
   */
  it('a task in a non-boot project synthesizes no issue link — health names the wrong repo (#526)', async () => {
    const issueRun = run('done', { markerRefs: { issue: 524 } })
    const health = {
      bootProject: 'cezar',
      repo: { root: '/repo', branch: 'main', remote: 'git@github.com:open-mercato/cezar.git' },
    }

    renderView(<ThreadView run={issueRun} thread={reduceThread(EVENTS)} />, undefined, health)
    await waitFor(() => {
      expect(document.querySelector('[data-slot="issue-link"]')?.getAttribute('href')).toBe(
        'https://github.com/open-mercato/cezar/issues/524',
      )
    })
    cleanup()

    const { queryClient } = renderView(
      <ProjectScopeProvider projectId="other-project">
        <ThreadView run={issueRun} thread={reduceThread(EVENTS)} />
      </ProjectScopeProvider>,
      undefined,
      health,
    )
    await waitFor(() => expect(queryClient.getQueryData(queryKeys.health)).toBeDefined())
    expect(document.querySelector('[data-slot="issue-link"]')).toBeNull()
  })

  it('a PR-subject closed run still gets its PR link and no invented issue link (#526)', () => {
    renderView(
      <ThreadView
        run={run('done', { pullRequestUrl: 'https://github.com/open-mercato/cezar/pull/900' })}
        thread={reduceThread(EVENTS)}
      />,
      undefined,
      { repo: { root: '/repo', branch: 'main', remote: 'git@github.com:open-mercato/cezar.git' } },
    )
    const footer = document.querySelector('[data-slot="thread-footer"]')
    expect(footer?.querySelector('[data-slot="pr-link"]')?.getAttribute('href')).toBe(
      'https://github.com/open-mercato/cezar/pull/900',
    )
    expect(footer?.querySelector('[data-slot="issue-link"]')).toBeNull()
  })

  it('running → no footer (the stream itself is the status), and no invented empty state', () => {
    renderView(<ThreadView run={run('running')} thread={reduceThread(EVENTS)} />)
    expect(document.querySelector('[data-slot="thread-footer"]')).toBeNull()
    expect(document.querySelector('[data-slot="thread-empty"]')).toBeNull()
  })

  it('an eventless run says so instead of rendering blank space', () => {
    renderView(<ThreadView run={run('running')} thread={reduceThread([])} />)
    expect(document.querySelector('[data-slot="thread-empty"]')?.textContent).toBe('No session events yet.')
  })

  it('an eventless QUEUED run gets the queued placeholder, not the generic empty line (#351)', () => {
    renderView(<ThreadView run={run('queued')} thread={reduceThread([])} />)
    const placeholder = document.querySelector('[data-slot="queued-state"]')
    expect(placeholder?.textContent).toContain('Waiting for a free agent slot')
    expect(placeholder?.textContent).toContain('quick-task · starts automatically')
    expect(document.querySelector('[data-slot="thread-empty"]')).toBeNull()
  })

  it('the queued placeholder\'s Start now posts start-now; a usage-limit hold hides it', async () => {
    const urlOf = (input: RequestInfo | URL) => (input instanceof Request ? input.url : String(input))
    const fetchMock = vi.fn((input: RequestInfo | URL) =>
      Promise.resolve(
        new Response(urlOf(input).endsWith('/start-now') ? '{"started":true}' : '[]', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    )
    const { unmount } = renderView(<ThreadView run={run('queued')} thread={reduceThread([])} />)
    vi.stubGlobal('fetch', fetchMock)
    fireEvent.click(document.querySelector('[data-slot="start-now"]') as HTMLElement)
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => urlOf(url).endsWith('/start-now'))).toBe(true))
    unmount()

    renderView(<ThreadView run={run('queued', { queueWaitReason: { kind: 'account-resume' } })} thread={reduceThread([])} />)
    expect(document.querySelector('[data-slot="start-now"]')).toBeNull()
  })

  it('the queued placeholder\'s Run First posts promote, also under a usage-limit hold', async () => {
    const urlOf = (input: RequestInfo | URL) => (input instanceof Request ? input.url : String(input))
    const fetchMock = vi.fn((_input: RequestInfo | URL) =>
      Promise.resolve(new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } })),
    )
    renderView(<ThreadView run={run('queued', { queueWaitReason: { kind: 'account-resume' } })} thread={reduceThread([])} />)
    vi.stubGlobal('fetch', fetchMock)
    fireEvent.click(document.querySelector('[data-slot="promote-run"]') as HTMLElement)
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => urlOf(url).endsWith('/promote'))).toBe(true))
  })

  it('the first real event replaces the queued placeholder', () => {
    renderView(<ThreadView run={run('queued')} thread={reduceThread([line(1, 'lifecycle', { message: 'cezar restarted — task re-queued' })])} />)
    expect(document.querySelector('[data-slot="queued-state"]')).toBeNull()
    expect(document.querySelector('[data-slot="note-line"]')?.textContent).toContain('re-queued')
  })

  it('no plan → no dock, no header mirror; steps present → the rail renders in the header', () => {
    renderView(
      <ThreadView
        run={run('running', {
          steps: [
            { id: 'task', name: 'Do the task', kind: 'agent', status: 'running', iterations: 1, tokensUsed: 0 },
            { id: 'verify', name: 'Verify', kind: 'check', status: 'pending', iterations: 1, tokensUsed: 0 },
          ],
        })}
        thread={reduceThread(EVENTS)}
      />,
    )
    expect(document.querySelector('[data-slot="plan-dock"]')).toBeNull()
    expect(document.querySelector('[data-slot="plan-mirror"]')).toBeNull()
    const summary = document.querySelector('[data-slot="workflow-steps"]')
    expect(summary).not.toBeNull()
    expect(summary!.textContent).toContain('Do the task')
    expect(summary!.textContent).toContain('step 1 of 2')
    const dots = [...document.querySelectorAll('[data-slot="step-dot"]')]
    expect(dots.map((dot) => dot.getAttribute('data-visual'))).toEqual(['active', 'pending'])
    expect(document.querySelector('[data-slot="step-row"]')).toBeNull()
  })

})
