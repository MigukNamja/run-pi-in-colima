import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { ApiRun } from '@open-mercato/cezar-api-client'
import { run, jsonResponse, stubFetch, renderHeader, itemActions, buttonNames, renderGitTab, tooltipOf, useRunHeaderLifecycle } from './run-header-test-helpers'

useRunHeaderLifecycle()

describe('Mark unread (#775)', () => {
  const FINISHED_AT = '2026-07-14T13:00:00.000Z'
  const SEEN_AT = '2026-07-14T13:05:00.000Z'
  /** A finished run that has already been read — the one state the action is offered in. */
  const readDone = (extra: Partial<ApiRun> = {}) =>
    run('done', { finishedAt: FINISHED_AT, seenAt: SEEN_AT, ...extra })

  it('offers the row for a read, finished run — first in the menu, ahead of Pin', async () => {
    stubFetch()
    renderHeader(readDone())
    expect(menuLabels(await openMenu()).slice(0, 2)).toEqual(['Mark unread', 'Pin'])
  })

  it.each([
    ['an already-unread run', run('done', { finishedAt: FINISHED_AT })],
    ['an archived run', readDone({ archived: true })],
    ['a cancelled run', run('cancelled', { finishedAt: FINISHED_AT, seenAt: SEEN_AT })],
    ['a still-running run', run('running', { seenAt: SEEN_AT })],
    ['a done run caught with no finishedAt', run('done', { seenAt: SEEN_AT })],
  ] as Array<[string, ApiRun]>)('hides the control for %s', async (_name, record) => {
    stubFetch()
    renderHeader(record)
    expect((await openMenu()).queryByRole('menuitem', { name: 'Mark unread' })).toBeNull()
  })

  it('Mark unread → POST /unread, bodyless like its read twin', async () => {
    const sent = stubFetch()
    renderHeader(readDone())
    fireEvent.click((await openMenu()).getByRole('menuitem', { name: 'Mark unread' }))
    await waitFor(() => {
      const request = sent.find((r) => r.path === '/api/v1/runs/r1/unread')
      expect(request?.method).toBe('POST')
      expect(request?.body).toBeUndefined()
    })
  })

  it('notifies the host BEFORE the request goes out, so the thread can suppress its auto-read', async () => {
    const sent = stubFetch()
    const onMarkedUnread = vi.fn(() => {
      expect(sent.some((r) => r.path === '/api/v1/runs/r1/unread')).toBe(false)
    })
    renderHeader(readDone(), onMarkedUnread)
    fireEvent.click((await openMenu()).getByRole('menuitem', { name: 'Mark unread' }))
    expect(onMarkedUnread).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(sent.some((r) => r.path === '/api/v1/runs/r1/unread')).toBe(true))
  })

  it('surfaces a server refusal as a danger toast and leaves the run read', async () => {
    stubFetch({
      '/api/v1/runs/r1/unread': () => jsonResponse({ error: 'not found' }, 404),
    })
    renderHeader(readDone())
    fireEvent.click((await openMenu()).getByRole('menuitem', { name: 'Mark unread' }))
    await waitFor(() => expect(screen.getByText('not found')).not.toBeNull())
  })
})

describe('the state toggles share one ON pattern (violet, filled, aria-pressed)', () => {
  const FINISHED_AT = '2026-07-14T13:00:00.000Z'
  const isOn = (row: HTMLElement) =>
    row.getAttribute('aria-pressed') === 'true' && (row.querySelector('svg')?.getAttribute('class') ?? '').includes('fill-violet/25')

  it.each([
    ['pinned', { pinned: true, pinnedAt: FINISHED_AT }, 'Unpin'],
    ['archived', { archived: true }, 'Unarchive'],
    ['unread', { finishedAt: FINISHED_AT }, 'Mark read'],
  ] as const)('%s → its row is ON', async (_state, extra, name) => {
    stubFetch()
    renderHeader(run('done', extra))
    expect(isOn((await openMenu()).getByRole('menuitem', { name }))).toBe(true)
  })

  it.each([
    ['Pin', {}],
    ['Archive', {}],
    ['Mark unread', { finishedAt: FINISHED_AT, seenAt: '2026-07-14T13:05:00.000Z' }],
  ] as const)('%s off → no ON styling, aria-pressed false', async (name, extra) => {
    stubFetch()
    renderHeader(run('done', extra))
    const row = (await openMenu()).getByRole('menuitem', { name })
    expect(row.getAttribute('aria-pressed')).toBe('false')
    expect(row.querySelector('svg')?.getAttribute('class')).not.toContain('text-violet')
  })

  it('read/unread is ONE row that flips state, not two', async () => {
    stubFetch()
    renderHeader(run('done', { finishedAt: FINISHED_AT }))
    const menu = await openMenu()
    expect(menu.queryByRole('menuitem', { name: 'Mark unread' })).toBeNull()
    expect(menu.getAllByRole('menuitem').filter((row: HTMLElement) => row.getAttribute('data-command') === 'toggle-read')).toHaveLength(1)
  })
})

describe('the git group of the ⋯ menu', () => {
  const openKebab = async () => {
    fireEvent.pointerDown(screen.getByRole('button', { name: 'More actions' }))
    return screen.findByRole('menu')
  }

  it('carries the git step and its draft alternative, in the policy\'s order', async () => {
    stubFetch({
      '/api/v1/runs/r1/git/status': () => jsonResponse({ uncommitted: 2, unpushed: null }),
      '/api/v1/health': () => jsonResponse({ forge: { kind: 'github', available: true } }),
    })
    renderHeader(run('done', { worktreePath: '/tmp/wt/r1', branch: 'cez/r1' }))
    await waitFor(() => expect(document.querySelector('[data-slot="git-button"]')).not.toBeNull())
    const menu = await openKebab()
    const items = [...menu.querySelectorAll('[role="menuitem"][data-action]')]
    expect(items[0]?.getAttribute('data-action')).toBe('create-pr')
    expect(items[1]?.getAttribute('data-action')).toBe('create-draft-pr')
  })

  it('the state toggles keep one icon each and turn violet when ON', async () => {
    stubFetch()
    renderHeader(run('done', { pinned: true, pinnedAt: '2026-08-29T10:00:00.000Z', finishedAt: '2026-07-14T13:00:00.000Z' }))
    const menu = within(await openKebab())
    const unread = menu.getByRole('menuitem', { name: 'Mark read' })
    expect(unread.getAttribute('aria-pressed')).toBe('true')
    expect(unread.querySelector('svg')?.getAttribute('class')).toContain('fill-violet/25')
    const pin = menu.getByRole('menuitem', { name: 'Unpin' })
    expect(pin.querySelector('svg')?.getAttribute('class')).toContain('text-violet')
    expect(menu.getByRole('menuitem', { name: 'Archive' }).querySelector('svg')?.getAttribute('class')).not.toContain('text-violet')
  })

  it('offers Stop… on every tab — the composer\'s ■ is the same confirm', async () => {
    stubFetch()
    renderHeader(run('running'))
    expect(within(await openKebab()).getByRole('menuitem', { name: 'Stop…' })).not.toBeNull()
    closeMenu()
    cleanup()
    stubFetch()
    renderGitTab(run('running'))
    expect(within(await openKebab()).getByRole('menuitem', { name: 'Stop…' })).not.toBeNull()
  })
})
