import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { run, jsonResponse, stubFetch, renderHeader, useRunHeaderLifecycle } from './run-header-test-helpers'

useRunHeaderLifecycle()

describe('meta line, tabs, pill and resume hint', () => {
  it.each([
    {
      name: 'both',
      refs: {
        referencedPullRequestUrl: 'https://github.com/open-mercato/cezar/pull/534',
        referencedIssueUrl: 'https://github.com/open-mercato/cezar/issues/544',
      },
      pr: true,
      issue: true,
    },
    {
      name: 'PR only',
      refs: { referencedPullRequestUrl: 'https://github.com/open-mercato/cezar/pull/534' },
      pr: true,
      issue: false,
    },
    {
      name: 'issue only',
      refs: { referencedIssueUrl: 'https://github.com/open-mercato/cezar/issues/544' },
      pr: false,
      issue: true,
    },
    { name: 'neither', refs: {}, pr: false, issue: false },
  ])('shows discovered tracker chips next to the branch ($name)', ({ refs, pr, issue }) => {
    stubFetch()
    renderHeader(run('done', { branch: 'cez/r1', ...refs }))
    const meta = document.querySelector('[data-slot="run-meta"]') as HTMLElement
    const branch = meta.querySelector('[data-slot="branch-chip"]')
    const prChip = meta.querySelector('[data-slot="pr-chip"]')
    const issueChip = meta.querySelector('[data-slot="issue-chip"]')

    expect(Boolean(prChip)).toBe(pr)
    expect(Boolean(issueChip)).toBe(issue)
    if (prChip) {
      expect(prChip.getAttribute('href')).toBe('https://github.com/open-mercato/cezar/pull/534')
      expect(prChip.textContent).toContain('#534')
      expect(branch?.parentElement?.nextElementSibling?.nextElementSibling).toBe(prChip.closest('[data-slot="run-pr-refs"]'))
    }
    if (issueChip) {
      expect(issueChip.getAttribute('href')).toBe('https://github.com/open-mercato/cezar/issues/544')
      expect(issueChip.textContent).toContain('Issue #544')
    }
  })

  it('tabs: Graph appears for a run with a workflow definition (a step list opens as its graph)', () => {
    stubFetch()
    const { unmount } = renderHeader(run('done'))
    expect(within(document.querySelector('[data-slot="run-tabs"]') as HTMLElement).queryByRole('link', { name: 'Graph' })).toBeNull()
    unmount()
    renderHeader(
      run('running', {
        workflowDef: {
          name: 'g',
          source: 'file',
          steps: [],
          graph: { nodes: [{ id: 'start', type: 'start' }], edges: [] },
        },
      }),
    )
    const tabs = within(document.querySelector('[data-slot="run-tabs"]') as HTMLElement)
    expect(tabs.getByRole('link', { name: 'Graph' }).getAttribute('href')).toBe('/tasks/r1/graph')
  })

  it('tabs: Graph is hidden for a one-step definition (quick-task) and shown for a multi-step one (#2246)', () => {
    stubFetch()
    const one = renderHeader(run('done', { workflowDef: { name: 'quick-task', source: 'built-in', steps: [{ id: 'do', prompt: '{{task}}' }] } }))
    expect(within(document.querySelector('[data-slot="run-tabs"]') as HTMLElement).queryByRole('link', { name: 'Graph' })).toBeNull()
    one.unmount()
    renderHeader(
      run('done', {
        workflowDef: { name: 'two', source: 'file', steps: [{ id: 'a', prompt: 'a' }, { id: 'b', prompt: 'b' }] },
      }),
    )
    expect(within(document.querySelector('[data-slot="run-tabs"]') as HTMLElement).getByRole('link', { name: 'Graph' })).toBeTruthy()
  })

  it('copies the branch name from its header chip and confirms it in the tooltip', async () => {
    stubFetch()
    const writeText = vi.fn(() => Promise.resolve())
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    renderHeader(run('done', { branch: 'cez/feature-branch' }))

    fireEvent.click(screen.getByRole('button', { name: 'Copy branch name cez/feature-branch' }))

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith('cez/feature-branch')
      expect(screen.getAllByText('Copied').length).toBeGreaterThan(0)
      expect(screen.getByRole('status').textContent).toBe('Branch name copied')
    })
  })

  it('keeps the full confirmation window after a rapid second copy', async () => {
    vi.useFakeTimers()
    const writeText = vi.fn(() => Promise.resolve())
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    renderHeader(run('done', { branch: 'cez/feature-branch' }))
    const chip = screen.getByRole('button', { name: 'Copy branch name cez/feature-branch' })

    fireEvent.click(chip)
    await act(async () => {})
    act(() => vi.advanceTimersByTime(1_000))
    fireEvent.click(chip)
    await act(async () => {})
    act(() => vi.advanceTimersByTime(500))

    expect(writeText).toHaveBeenCalledTimes(2)
    expect(screen.getAllByText('Copied').length).toBeGreaterThan(0)
    vi.useRealTimers()
  })

  it.each([
    ['has no Clipboard API', {}],
    ['is denied clipboard access', { clipboard: { writeText: () => Promise.reject(new Error('denied')) } }],
  ])('shows the branch itself when the browser %s', async (_case, navigatorStub) => {
    stubFetch()
    vi.stubGlobal('navigator', navigatorStub)
    renderHeader(run('done', { branch: 'cez/feature-branch' }))

    fireEvent.click(screen.getByRole('button', { name: 'Copy branch name cez/feature-branch' }))

    expect(await screen.findByText('Branch: cez/feature-branch')).not.toBeNull()
  })

  it('clears the pending copy confirmation when the header unmounts', async () => {
    vi.useFakeTimers()
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout')
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: () => Promise.resolve() } })
    const view = renderHeader(run('done', { branch: 'cez/feature-branch' }))

    fireEvent.click(screen.getByRole('button', { name: 'Copy branch name cez/feature-branch' }))
    await act(async () => {})
    const dismissCall = setTimeoutSpy.mock.calls.findIndex(([, delay]) => delay === 1_500)
    expect(dismissCall).toBeGreaterThanOrEqual(0)
    const dismissTimer = setTimeoutSpy.mock.results[dismissCall]?.value
    view.unmount()
    expect(clearTimeoutSpy).toHaveBeenCalledWith(dismissTimer)
    vi.useRealTimers()
  })

  it('a queued run shows its position in the pill, from the shared runs list', async () => {
    stubFetch({
      '/api/v1/runs': () =>
        jsonResponse([
          run('queued', { id: 'earlier', createdAt: '2026-07-14T11:00:00.000Z' }),
          run('queued'),
        ]),
    })
    renderHeader(run('queued'))
    await waitFor(() => {
      expect(document.querySelector('[data-slot="pill"]')?.textContent).toBe('Queued #2')
    })
  })

  it('a closed run with a session offers the per-backend takeover command from the menu, never inline', async () => {
    stubFetch()
    const writeText = vi.fn(() => Promise.resolve())
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    renderHeader(run('failed', { runner: 'opencode', worktreePath: '/tmp/wt' }))
    expect(document.querySelector('[data-slot="resume-hint"]')).toBeNull()
    fireEvent.click((await openMenu()).getByRole('menuitem', { name: 'Copy take-over command' }))
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith('cd /tmp/wt && opencode --session sess-1')
    })
  })
})
