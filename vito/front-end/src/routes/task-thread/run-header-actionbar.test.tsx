import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { RunStatus } from '@open-mercato/cezar-api-client'
import { type RunTab } from './run-header'
import { run, jsonResponse, stubFetch, renderHeader, actionBar, itemActions, buttonNames, tooltipOf, cleanupTooltip, useRunHeaderLifecycle } from './run-header-test-helpers'

useRunHeaderLifecycle()

describe('action bar visibility per status (the legacy rules, rendered)', () => {
  const icons = ['Pin', 'Archive', 'Delete']
  const sessionMatrix: Array<{ status: RunStatus; visible: string[] }> = [
    { status: 'queued', visible: icons },
    { status: 'running', visible: icons },
    { status: 'waiting', visible: icons },
    { status: 'review', visible: [...icons, 'Open in…'] },
    { status: 'done', visible: [...icons, 'Open in…'] },
    { status: 'failed', visible: [...icons, 'Open in…'] },
    { status: 'cancelled', visible: [...icons, 'Open in…'] },
  ]

  it.each(sessionMatrix)('session tab: $status → $visible', ({ status, visible }) => {
    stubFetch()
    renderHeader(run(status))
    expect(buttonNames(actionBar())).toEqual(visible)
  })

  it.each<RunTab>(['session', 'changes', 'commits', 'files', 'notes', 'preview'])(
    'the %s tab offers no header Continue — the chat box’s send is Continue',
    async (tab) => {
      stubFetch()
      renderHeader(run('done'), undefined, undefined, undefined, tab)
      expect(actionBar().queryByRole('button', { name: 'Continue' })).toBeNull()
      fireEvent.pointerDown(screen.getByRole('button', { name: 'Run actions' }))
      const menu = within(await screen.findByRole('menu'))
      expect(menu.queryByRole('menuitem', { name: 'Continue' })).toBeNull()
    },
  )

  it('the action icons sit next to the tabs, after the labelled Open in…; the title row has none', () => {
    stubFetch()
    renderHeader(run('done'))
    const openIn = actionBar().getByRole('button', { name: 'Open in…' })
    expect(openIn.textContent).toContain('Open in…')
    expect(actionBar().getByRole('button', { name: 'Pin' })).not.toBeNull()
    const titleRow = document.querySelector('[data-slot="run-identity"]')?.parentElement as HTMLElement
    expect(titleRow.querySelector('[data-slot="task-item-actions"]')).toBeNull()
  })

  it.each(['queued', 'running', 'waiting', 'review', 'done', 'failed', 'cancelled'] as RunStatus[])(
    'icons for %s: Pin · Archive · Delete, always in place',
    (status) => {
      stubFetch()
      renderHeader(run(status))
      expect(buttonNames(itemActions()).slice(0, 3)).toEqual(['Pin', 'Archive', 'Delete'])
    },
  )

  it.each(['queued', 'running', 'waiting'] as RunStatus[])(
    'a live (%s) run greys Archive and Delete out, saying why',
    async (status) => {
      stubFetch()
      renderHeader(run(status))
      for (const name of ['Archive', 'Delete']) {
        const button = itemActions().getByRole('button', { name })
        expect(button.getAttribute('aria-disabled')).toBe('true')
        expect(await tooltipOf(button)).toBe('Stop the task first')
        cleanupTooltip(button)
      }
      expect(itemActions().getByRole('button', { name: 'Pin' }).getAttribute('aria-disabled')).toBeNull()
    },
  )

  it('a greyed-out Archive sends nothing when clicked', async () => {
    const sent = stubFetch()
    renderHeader(run('running'))
    fireEvent.click(itemActions().getByRole('button', { name: 'Archive' }))
    fireEvent.click(itemActions().getByRole('button', { name: 'Delete' }))
    await act(() => Promise.resolve())
    expect(sent.some((r) => r.path === '/api/v1/runs/r1/archive')).toBe(false)
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('an archived run offers Unarchive instead of Archive', () => {
    stubFetch()
    renderHeader(run('done', { archived: true }))
    expect(itemActions().queryByRole('button', { name: 'Archive' })).toBeNull()
    expect(itemActions().getByRole('button', { name: 'Unarchive' })).not.toBeNull()
  })

  it('the status sits top right, just before the git button; progress follows the title', async () => {
    stubFetch({
      '/api/v1/runs/r1/git/status': () => jsonResponse({ uncommitted: 2, unpushed: null }),
      '/api/v1/health': () => jsonResponse({ forge: { kind: 'github', available: true } }),
    })
    renderHeader(run('done', { worktreePath: '/tmp/wt/r1', branch: 'cez/r1' }), undefined, { done: 1, total: 3 })
    const identity = document.querySelector('[data-slot="run-identity"]') as HTMLElement
    expect(identity.querySelector('[data-slot="pill"]')).toBeNull()
    expect(identity.lastElementChild?.getAttribute('data-slot')).toBe('plan-mirror')
    const pills = document.querySelectorAll('[data-slot="pill"]')
    expect(pills).toHaveLength(1)
    const pill = pills[0] as HTMLElement
    expect(pill.parentElement?.className).toContain('ml-auto')
    const gitButton = await waitFor(() => {
      const el = document.querySelector('[data-slot="git-button"]')
      expect(el).not.toBeNull()
      return el as HTMLElement
    })
    expect(pill.compareDocumentPosition(gitButton) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('the details row reads workflow · branch · diff · PR', () => {
    stubFetch()
    renderHeader(
      run('done', {
        branch: 'cez/r1',
        diffStat: { adds: 0, dels: 0, files: 0 },
        pullRequestUrl: 'https://github.com/open-mercato/cezar/pull/1311',
      }),
    )
    const meta = document.querySelector('[data-slot="run-meta"]') as HTMLElement
    const diff = meta.querySelector('[data-slot="diff-stat"]') as HTMLElement
    const pr = meta.querySelector('[data-slot="pr-chip"]') as HTMLElement
    expect(diff.compareDocumentPosition(pr) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('collapses the desktop header to its title and tabs, and remembers it', () => {
    stubFetch()
    try {
      window.localStorage.removeItem('cez:run-header-collapsed')
    } catch {}
    renderHeader(run('done'))
    const details = document.querySelector('[data-slot="run-details"]') as HTMLElement
    expect(details.className).toContain('md:block')
    fireEvent.click(screen.getByRole('button', { name: 'Collapse header' }))
    expect(details.className).toContain('md:hidden')
    expect(screen.getByRole('button', { name: 'Expand header' }).getAttribute('aria-expanded')).toBe('false')
    expect(window.localStorage.getItem('cez:run-header-collapsed')).toBe('1')
    fireEvent.click(screen.getByRole('button', { name: 'Expand header' }))
    expect(details.className).toContain('md:block')
    expect(window.localStorage.getItem('cez:run-header-collapsed')).toBeNull()
  })

  it('tokens, cost and the agent badge sit once in the meta row, leaving the tabs line to navigation', () => {
    stubFetch()
    renderHeader(run('done', { costUsd: 12, inputTokens: 152, outputTokens: 37_300 }))
    expect(document.querySelector('[data-slot="run-tabs"] [data-slot="run-usage"]')).toBeNull()
    const usage = document.querySelectorAll('[data-slot="run-meta"] [data-slot="run-usage"]')
    expect(usage).toHaveLength(1)
    expect(usage[0]!.textContent).toContain('$12')
    expect(usage[0]!.querySelector('[data-slot="agent-badge"]')).not.toBeNull()
  })
})
