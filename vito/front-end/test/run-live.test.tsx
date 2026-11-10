/** @vitest-environment jsdom */
/**
 * #522 — the run page's live socket layer, and its polling fallback.
 *
 * The route holds one `run:<id>` subscription next to its 4 s poll. A frame arriving between
 * polls patches the cached record with no fetch at all (the immediacy); a socket that never
 * comes up leaves the poll untouched (the fallback — the page never freezes, because nothing
 * about the query depends on the socket).
 */
import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createQueryClient } from '@/api/query-client'
import { TaskWorkspaceRoute } from '@/routes/task-workspace/task-workspace'
import type { ApiRun } from '@open-mercato/cezar-api-client'

const RUN_ID = '20261109-101010-abc123'

const QUEUED: ApiRun = {
  id: RUN_ID,
  title: 'ship the cockpit',
  task: 'ship the cockpit',
  workflow: 'direct',
  runner: 'pi',
  status: 'queued',
  branch: `vito/${RUN_ID}`,
  createdAt: '2026-11-09T10:10:10.000Z',
  tokensUsed: 0,
  archived: false,
  steps: [],
}

const RUNNING_ROW: ApiRun = { ...QUEUED, status: 'running', startedAt: '2026-11-09T10:10:12.000Z' }

class FakeWebSocket {
  static instances: FakeWebSocket[] = []

  url: string
  readyState = 0
  sent: string[] = []
  handlers = new Map<string, Set<(event: unknown) => void>>()

  constructor(url: string) {
    this.url = url
    FakeWebSocket.instances.push(this)
  }

  addEventListener(name: string, handler: (event: unknown) => void): void {
    const set = this.handlers.get(name) ?? new Set()
    set.add(handler)
    this.handlers.set(name, set)
  }

  send(data: string): void {
    this.sent.push(data)
  }

  close(): void {
    this.readyState = 3
    this.fire('close', {})
  }

  fire(name: string, event: unknown): void {
    for (const handler of this.handlers.get(name) ?? []) handler(event)
  }
}

function openedSocket(ws: FakeWebSocket): FakeWebSocket {
  ws.readyState = 1
  ws.fire('open', {})
  return ws
}

function refusedSocket(ws: FakeWebSocket): FakeWebSocket {
  ws.close()
  return ws
}

function deliverMessage(ws: FakeWebSocket, frame: unknown): void {
  ws.fire('message', { data: JSON.stringify(frame) })
}

function sentFrames(ws: FakeWebSocket): unknown[] {
  return ws.sent.map((raw) => JSON.parse(raw) as unknown)
}

const instance = (index: number): FakeWebSocket => {
  const ws = FakeWebSocket.instances[index]
  if (!ws) throw new Error(`no FakeWebSocket instance #${index}`)
  return ws
}

function renderRoute(): { statusSlot: () => string | null } {
  render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={[`/tasks/${RUN_ID}`]}>
        <Routes>
          <Route path="/tasks/:id" element={<TaskWorkspaceRoute />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return {
    statusSlot: () => (document.querySelector('[data-slot="run-facts-status"]') as HTMLElement | null)?.textContent ?? null,
  }
}

/** The steward's frame, wrapped the way the socket delivers it. */
function eventFrame(status: string, extra: Record<string, unknown> = {}): unknown {
  return {
    type: 'event',
    topic: `run:${RUN_ID}`,
    data: { kind: 'run-status', id: RUN_ID, status, startedAt: null, closedAt: null, exitReason: null, ...extra },
  }
}

/** Deliver a socket frame and flush: the cache notification lands on a `setTimeout(0)`. */
async function deliver(ws: FakeWebSocket, frame: unknown): Promise<void> {
  await act(async () => {
    deliverMessage(ws, frame)
    await vi.advanceTimersByTimeAsync(0)
  })
}

beforeEach(() => {
  FakeWebSocket.instances = []
  vi.stubGlobal('WebSocket', FakeWebSocket as unknown as typeof WebSocket)
  vi.stubGlobal('fetch', vi.fn())
  vi.useFakeTimers({ shouldAdvanceTime: true })
})

afterEach(() => {
  cleanup()
  for (const ws of FakeWebSocket.instances) {
    if (ws.readyState < 3) ws.close()
  }
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('the run page under a live socket (#522)', () => {
  it('subscribes to run:<id>, takes a transition between polls with no fetch, and stops polling once a terminal frame lands', async () => {
    const fetchMock = vi.fn(async () => Response.json(QUEUED))
    vi.stubGlobal('fetch', fetchMock)
    const view = renderRoute()

    await waitFor(() => expect(view.statusSlot()).toContain('queued'))
    expect(fetchMock).toHaveBeenCalledTimes(1)

    act(() => openedSocket(instance(0)))
    await waitFor(() => expect(sentFrames(instance(0))).toEqual([{ type: 'subscribe', topic: `run:${RUN_ID}` }]))

    await deliver(instance(0), eventFrame('running', { startedAt: RUNNING_ROW.startedAt }))
    expect(view.statusSlot()).toContain('running')
    expect(fetchMock).toHaveBeenCalledTimes(1)

    await deliver(instance(0), eventFrame('done', { closedAt: '2026-11-09T10:12:00.000Z' }))
    expect(view.statusSlot()).toContain('done')

    await act(async () => {
      await vi.advanceTimersByTimeAsync(9000)
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('a socket that is refused never freezes the page: the poll keeps answering', async () => {
    const fetchMock = vi.fn(async () => Response.json(QUEUED))
    vi.stubGlobal('fetch', fetchMock)
    const view = renderRoute()

    await waitFor(() => expect(view.statusSlot()).toContain('queued'))
    expect(fetchMock).toHaveBeenCalledTimes(1)

    act(() => refusedSocket(instance(0)))

    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000)
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)

    fetchMock.mockResolvedValueOnce(Response.json(RUNNING_ROW))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000)
    })
    expect(view.statusSlot()).toContain('running')
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })
})
