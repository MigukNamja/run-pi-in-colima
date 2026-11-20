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

  it('offers the control for a read, finished run — an icon of its own, ahead of Pin', async () => {
    stubFetch()
    renderHeader(readDone())
    expect(buttonNames(itemActions())).toEqual(['Mark unread', 'Pin', 'Archive', 'Delete'])
    const button = itemActions().getByRole('button', { name: 'Mark unread' })
    expect(button.querySelector('.bg-violet')).toBeNull()
    expect(await tooltipOf(button)).toBe('Mark unread — put it back in your unread list')
  })

  it.each([
    ['an already-unread run', run('done', { finishedAt: FINISHED_AT })],
    ['an archived run', readDone({ archived: true })],
    ['a cancelled run', run('cancelled', { finishedAt: FINISHED_AT, seenAt: SEEN_AT })],
    ['a still-running run', run('running', { seenAt: SEEN_AT })],
    ['a done run caught with no finishedAt', run('done', { seenAt: SEEN_AT })],
  ] as Array<[string, ApiRun]>)('hides the control for %s', (_name, record) => {
    stubFetch()
    renderHeader(record)
    expect(itemActions().queryByRole('button', { name: 'Mark unread' })).toBeNull()
  })

  it('Mark unread → POST /unread, bodyless like its read twin', async () => {
    const sent = stubFetch()
    renderHeader(readDone())
    fireEvent.click(itemActions().getByRole('button', { name: 'Mark unread' }))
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
    fireEvent.click(itemActions().getByRole('button', { name: 'Mark unread' }))
    expect(onMarkedUnread).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(sent.some((r) => r.path === '/api/v1/runs/r1/unread')).toBe(true))
  })

  it('surfaces a server refusal as a danger toast and leaves the run read', async () => {
    stubFetch({
      '/api/v1/runs/r1/unread': () => jsonResponse({ error: 'not found' }, 404),
    })
    renderHeader(readDone())
    fireEvent.click(itemActions().getByRole('button', { name: 'Mark unread' }))
    await waitFor(() => expect(screen.getByText('not found')).not.toBeNull())
  })

  it('is in the mobile kebab too, under the same rule', async () => {
    stubFetch()
    renderHeader(readDone())
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Run actions' }))
    const menu = within(await screen.findByRole('menu'))
    expect(menu.getByRole('menuitem', { name: 'Mark unread' })).not.toBeNull()
  })
})

describe('the state toggles share one ON pattern (violet, filled, aria-pressed)', () => {
  const FINISHED_AT = '2026-07-14T13:00:00.000Z'
  const isOn = (button: HTMLElement) =>
    button.getAttribute('aria-pressed') === 'true' &&
    button.className.includes('text-violet') &&
    button.className.includes('[&_svg]:fill-violet/25')

  it.each([
    ['pinned', { pinned: true, pinnedAt: FINISHED_AT }, 'Unpin'],
    ['archived', { archived: true }, 'Unarchive'],
    ['unread', { finishedAt: FINISHED_AT }, 'Mark read'],
  ] as const)('%s → its toggle is ON', (_state, extra, name) => {
    stubFetch()
    renderHeader(run('done', extra))
    expect(isOn(itemActions().getByRole('button', { name }))).toBe(true)
  })

  it.each([
    ['Pin', {}],
    ['Archive', {}],
    ['Mark unread', { finishedAt: FINISHED_AT, seenAt: '2026-07-14T13:05:00.000Z' }],
  ] as const)('%s off → no ON styling, aria-pressed false', (name, extra) => {
    stubFetch()
    renderHeader(run('done', extra))
    const button = itemActions().getByRole('button', { name })
    expect(button.getAttribute('aria-pressed')).toBe('false')
    expect(button.className).not.toContain('text-violet')
  })

  it('read/unread is ONE envelope that flips state, not two different icons', () => {
    stubFetch()
    renderHeader(run('done', { finishedAt: FINISHED_AT }))
    expect(itemActions().queryByRole('button', { name: 'Mark unread' })).toBeNull()
    expect(document.querySelectorAll('[data-slot="unread-toggle"]')).toHaveLength(1)
  })
})

describe('the phone action menu mirrors the desktop rows', () => {
  const openKebab = async () => {
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Run actions' }))
    return screen.findByRole('menu')
  }

  it('leads with the git step — Create PR and its draft alternative', async () => {
    stubFetch({
      '/api/v1/runs/r1/git/status': () => jsonResponse({ uncommitted: 2, unpushed: null }),
      '/api/v1/health': () => jsonResponse({ forge: { kind: 'github', available: true } }),
    })
    renderHeader(run('done', { worktreePath: '/tmp/wt/r1', branch: 'cez/r1' }))
    await waitFor(() => expect(document.querySelector('[data-slot="git-button"]')).not.toBeNull())
    const menu = await openKebab()
    const items = [...menu.querySelectorAll('[role="menuitem"]')]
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

  it('leaves Stop to the composer on the Session tab, and offers it elsewhere', async () => {
    stubFetch()
    renderHeader(run('running'))
    expect(within(await openKebab()).queryByRole('menuitem', { name: 'Stop' })).toBeNull()

    cleanup()
    stubFetch()
    renderGitTab(run('running'))
    expect(within(await openKebab()).getByRole('menuitem', { name: 'Stop' })).not.toBeNull()
  })
})
