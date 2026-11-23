import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { resetToasts } from '@/components/ui/toaster'
import { createQueryClient } from '@/api/query-client'
import type { ApiRun } from '@open-mercato/cezar-api-client'

import { TaskThreadRoute } from './task-thread'
import { historyBodyFor, run } from './task-thread-test-helpers'

afterEach(() => {
  act(() => resetToasts())
  cleanup()
  vi.unstubAllGlobals()
})

/**
 * Read receipts through the real route (#unread-done-items, #775). These drive the whole loop —
 * fetch → cache → the auto-mark-read effect → the header's Mark unread → fetch again — because
 * the interesting behavior only exists at that junction: the effect and the action pull the
 * receipt in opposite directions on the very same record.
 */
describe('TaskThreadRoute — read receipts', () => {
  const FINISHED_AT = '2026-07-14T13:00:00.000Z'
  const SEEN_AT = '2026-07-14T13:05:00.000Z'
  const RE_SEEN_AT = '2026-07-14T14:00:00.000Z'

  const jsonResponse = (body: unknown) =>
    new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })

  /** A fetch stub that actually MODELS the receipt: `/read` stamps it, `/unread` clears it, and
   *  `GET /runs/:id` answers the current record. A stub that always replayed the initial record
   *  would hide the exact bug this suite exists for — the effect re-firing on a cleared receipt. */
  function stubReceiptServer(initial: ApiRun) {
    const sent: Array<{ path: string; method: string }> = []
    let current: ApiRun = { ...initial }
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init: RequestInit = {}) => {
        const path = String(input)
        const method = init.method ?? 'GET'
        sent.push({ path, method })
        if (method === 'POST' && path === `/api/v1/runs/${initial.id}/read`) {
          current = { ...current, seenAt: RE_SEEN_AT }
          return Promise.resolve(jsonResponse(current))
        }
        if (method === 'POST' && path === `/api/v1/runs/${initial.id}/unread`) {
          const { seenAt: _cleared, ...rest } = current
          current = rest as ApiRun
          return Promise.resolve(jsonResponse(current))
        }
        const history = historyBodyFor(path, initial.id)
        if (history !== undefined) return Promise.resolve(jsonResponse(history))
        if (path === `/api/v1/runs/${initial.id}`) return Promise.resolve(jsonResponse(current))
        if (path === '/api/v1/runs/r2') {
          return Promise.resolve(jsonResponse({ ...initial, id: 'r2', seenAt: RE_SEEN_AT }))
        }
        const neighbourHistory = historyBodyFor(path, 'r2')
        if (neighbourHistory !== undefined) return Promise.resolve(jsonResponse(neighbourHistory))
        if (path === '/api/v1/runs') return Promise.resolve(jsonResponse([]))
        if (path === '/api/v1/providers/status') {
          return Promise.resolve(
            jsonResponse({
              providers: [
                { provider: 'claude', status: 'connected', enabled: true },
                { provider: 'codex', status: 'not-installed', enabled: true },
                { provider: 'opencode', status: 'not-installed', enabled: true },
              ],
            }),
          )
        }
        return Promise.resolve(jsonResponse({}))
      }),
    )
    return { sent, currentRecord: () => current }
  }

  /** A fresh visit to `/tasks/:id` — a NEW route instance every time, which is what makes the
   *  suppression's per-visit reset observable. The query client is shared across visits on
   *  purpose: navigating away and back inside the cockpit does not empty the cache. */
  function visit(id: string, queryClient = createQueryClient()) {
    const view = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[`/tasks/${id}`]}>
          <Routes>
            <Route path="/tasks/:id" element={<TaskThreadRoute />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    return { ...view, queryClient }
  }

  const posted = (sent: Array<{ path: string; method: string }>, path: string) =>
    sent.filter((r) => r.method === 'POST' && r.path === path).length

  it('opening an unread finished task marks it read', async () => {
    const { sent } = stubReceiptServer(run('done', { finishedAt: FINISHED_AT }))
    visit('r1')
    await waitFor(() => expect(posted(sent, '/api/v1/runs/r1/read')).toBe(1))
  })

  it('marking unread inside the open thread is NOT re-stamped by the auto-read effect', async () => {
    const { sent, currentRecord } = stubReceiptServer(
      run('done', { finishedAt: FINISHED_AT, seenAt: SEEN_AT }),
    )
    visit('r1')

    await clickMarkUnread()
    await waitFor(() => expect(posted(sent, '/api/v1/runs/r1/unread')).toBe(1))

    await waitFor(() => expect(currentRecord().seenAt).toBeUndefined())
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(posted(sent, '/api/v1/runs/r1/read')).toBe(0)
    expect(currentRecord().seenAt).toBeUndefined()
  })

  it('a later fresh visit marks it read again — reopening the mail still counts', async () => {
    const { sent, currentRecord } = stubReceiptServer(
      run('done', { finishedAt: FINISHED_AT, seenAt: SEEN_AT }),
    )
    const first = visit('r1')

    await clickMarkUnread()
    await waitFor(() => expect(currentRecord().seenAt).toBeUndefined())
    expect(posted(sent, '/api/v1/runs/r1/read')).toBe(0)
    first.unmount()

    visit('r1', first.queryClient)
    await waitFor(() => expect(posted(sent, '/api/v1/runs/r1/read')).toBe(1))
    expect(currentRecord().seenAt).toBe(RE_SEEN_AT)
  })

  it('going to another task and back inside the cockpit marks it read again', async () => {
    const { sent, currentRecord } = stubReceiptServer(
      run('done', { finishedAt: FINISHED_AT, seenAt: SEEN_AT }),
    )
    let go: (to: string) => void = () => {}
    function Navigator() {
      const navigate = useNavigate()
      go = (to) => void navigate(to)
      return null
    }
    render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter initialEntries={['/tasks/r1']}>
          <Navigator />
          <Routes>
            <Route path="/tasks/:id" element={<TaskThreadRoute />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )

    await clickMarkUnread()
    await waitFor(() => expect(currentRecord().seenAt).toBeUndefined())
    expect(posted(sent, '/api/v1/runs/r1/read')).toBe(0)

    act(() => go('/tasks/r2'))
    await waitFor(() => expect(sent.some((r) => r.path === '/api/v1/runs/r2')).toBe(true))
    act(() => go('/tasks/r1'))
    await waitFor(() => expect(posted(sent, '/api/v1/runs/r1/read')).toBe(1))
    expect(currentRecord().seenAt).toBe(RE_SEEN_AT)
  })

  it('an unread finished task offers Mark read, and it marks it read', async () => {
    const { sent, currentRecord } = stubReceiptServer(
      run('done', { finishedAt: FINISHED_AT, seenAt: SEEN_AT }),
    )
    visit('r1')
    await clickMarkUnread()
    await waitFor(() => expect(currentRecord().seenAt).toBeUndefined())
    fireEvent.click(await headerMenuItem('Mark read'))
    await waitFor(() => expect(posted(sent, '/api/v1/runs/r1/read')).toBe(1))
    expect(await headerMenuItem('Mark unread')).not.toBeNull()
  })

  it('the control appears as soon as opening the task has marked it read', async () => {
    const { sent } = stubReceiptServer(run('done', { finishedAt: FINISHED_AT }))
    visit('r1')
    await waitFor(() => expect(posted(sent, '/api/v1/runs/r1/read')).toBe(1))
    expect(await headerMenuItem('Mark unread')).not.toBeNull()
  })
})

/** A row of the header's ⋯ menu (the palette's actions), the menu opened on the way. */
async function headerMenuItem(name: string): Promise<HTMLElement> {
  fireEvent.pointerDown(await screen.findByRole('button', { name: 'More actions' }))
  const menu = await screen.findByRole('menu')
  return waitFor(() => within(menu).getByRole('menuitem', { name }))
}

/** Mark unread is a row of the header's ⋯ menu. */
async function clickMarkUnread(): Promise<void> {
  fireEvent.click(await headerMenuItem('Mark unread'))
}
