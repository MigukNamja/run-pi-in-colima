import { lifecycleQueryKeys } from './worktree-lifecycle'
import { MemoryRouter } from 'react-router'
import { TaskRow } from '@/routes/dashboard/rows'
import { dashboardTruthRevision, reconcileDashboardTruth } from './dashboard-truth'
import { dashboardLive } from './dashboard-live'
import { QueryClientProvider, QueryObserver, type QueryClient } from '@tanstack/react-query'
import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createUsageStore, type UsageStore } from './events'
import { managerKeys } from './managers'
import { connectionStatus } from './connection-status'
import { GlobalEventsProvider, POLL_WHILE_DOWN_MS, PROBE_DELAY_MS, PROBE_WHILE_DOWN_MS, RECONCILE_TIMEOUT_MS, RETURN_SILENCE_MS, useGlobalEvents, useRunUsage, useUsage } from './global-events'
import { setApiScope, WORKSPACE_RUN_EVENT_OMITTED_KEYS } from '@open-mercato/cezar-api-client'
import { createQueryClient } from './query-client'
import { queryKeys, useProviderStatus, useRuns, useTodos, workspaceQueryKeys } from './queries'
import { HIDDEN_STREAM_GRACE_MS, RUN_EVENT_BATCH_MS } from './run-events'
import type { ApiRun, ProviderStatusResponse, RunRecord } from '@open-mercato/cezar-api-client'

/**
 * jsdom ships no EventSource at all (it is not in its supported-API set), so there is nothing to
 * spy on — the stub *is* the test double. Same lesson as `matchMedia` in the theme tests: stub the
 * missing global with something controllable rather than skip the behavior that depends on it.
 *
 * It implements only what the hook touches, and adds the levers the hook cannot: emit a message,
 * complete the connection, drop it the two ways a real one drops.
 */
export class FakeEventSource {
  static instances: FakeEventSource[] = []
  static get last(): FakeEventSource {
    const instance = FakeEventSource.instances.at(-1)
    if (!instance) throw new Error('no EventSource was constructed')
    return instance
  }

  /** CONNECTING, as a real one starts. */
  readyState = 0
  closeCount = 0
  private readonly listeners = new Map<string, Set<(event: Event) => void>>()

  constructor(readonly url: string, readonly init?: EventSourceInit) {
    FakeEventSource.instances.push(this)
  }

  addEventListener(name: string, fn: (event: Event) => void): void {
    const set = this.listeners.get(name) ?? new Set()
    set.add(fn)
    this.listeners.set(name, set)
  }

  removeEventListener(name: string, fn: (event: Event) => void): void {
    this.listeners.get(name)?.delete(fn)
  }

  close(): void {
    this.readyState = 2
    this.closeCount += 1
  }

  private dispatch(name: string, event: Event): void {
    act(() => {
      for (const fn of this.listeners.get(name) ?? []) fn(event)
    })
  }


  /** The server accepted the stream. */
  open(): void {
    this.readyState = 1
    this.dispatch('open', new Event('open'))
  }

  /** One `event:`/`data:` frame. */
  emit(name: string, data: string): void {
    this.dispatch(name, new MessageEvent(name, { data }))
  }

  /** A dropped connection the browser will retry on its own. */
  drop(): void {
    this.readyState = 0
    this.dispatch('error', new Event('error'))
  }

  /** A connection the browser gave up on — what a non-2xx from a restarting server produces. */
  fail(): void {
    this.readyState = 2
    this.dispatch('error', new Event('error'))
  }
}

export function runRecord(id: string, over: Partial<RunRecord> = {}): RunRecord {
  return {
    id,
    title: id,
    workflow: 'quick-task',
    task: 'do it',
    status: 'running',
    createdAt: '2026-07-14T10:00:00.000Z',
    tokensUsed: 0,
    archived: false,
    steps: [],
    ...over,
  }
}

export const SAMPLE = { cpuPct: 12, rssBytes: 1024, procCount: 3 }

/** The boot project's id, as `GET /api/v1/health` reports it (`bootProject`). Unscoped, the
 *  workspace stream's filter compares every stamp against it. */
export const BOOT = 'boot'

export const CONNECTED_PROVIDERS: ProviderStatusResponse = {
  providers: [
    { provider: 'claude', status: 'connected', enabled: true },
    { provider: 'codex', status: 'connected', enabled: false },
    { provider: 'opencode', status: 'connected', enabled: true },
    { provider: 'cursor', status: 'not-installed', enabled: true },
  ],
}

/** A `run` frame as the workspace stream sends it (step 2.8): the record with a `project`
 *  stamp riding along, which the parser strips back off before the reducers see it. */
export function stampedRun(record: RunRecord, project = BOOT): string {
  return JSON.stringify({ ...record, project })
}

/** A `run` frame exactly as the workspace stream sends it now: the thread-only keys left off. */
export function slimRun(record: RunRecord, project = BOOT): string {
  const frame: Record<string, unknown> = { ...record, project }
  for (const key of WORKSPACE_RUN_EVENT_OMITTED_KEYS) delete frame[key]
  return JSON.stringify(frame)
}

export async function flushRunEvents(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, RUN_EVENT_BATCH_MS + 5))
  })
}

export let client: QueryClient
export let usage: UsageStore

export function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>
}

/** Mount the stream and hand back the levers. */
export function mount() {
  const view = renderHook(() => useGlobalEvents(usage), { wrapper })
  return { ...view, source: FakeEventSource.last }
}

export function setVisibility(state: 'visible' | 'hidden'): void {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true })
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'))
  })
}

export function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

export function deferredResponse() {
  let resolve!: (response: Response) => void
  const promise = new Promise<Response>((resolvePromise) => {
    resolve = resolvePromise
  })
  return { promise, resolve }
}

export function installGlobalEventsHooks(): void {
  beforeEach(() => {
    FakeEventSource.instances = []
    vi.stubGlobal('EventSource', FakeEventSource)
    vi.stubGlobal('fetch', vi.fn())
    client = createQueryClient()
    usage = createUsageStore()
    client.setQueryData(queryKeys.health, { bootProject: BOOT })
    setVisibility('visible')
  })

  afterEach(() => {
    cleanup()
    setApiScope(null)
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })
}

/** The keys a reconcile must reach. */
export function invalidatedKeys(spy: { mock: { calls: unknown[][] } }): unknown[] {
  return spy.mock.calls.map((call) => (call[0] as { queryKey: unknown }).queryKey)
}
