import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { HostUsageProvider, useHostUsageStore } from '@/api/host-usage'
import { createQueryClient } from '@/api/query-client'
import type { HostUsage } from '@open-mercato/cezar-api-client'
import { HostUsageWidget, HOST_WIDGET_STALE_MS } from './host-usage-widget'

/**
 * The sidebar glance (spec `.ai/specs/2026-09-20-host-telemetry-sidebar-widget.md`, §UI/UX): the
 * three states that must be honest (`sampling…` before a first CPU point, `stale` after the
 * re-armed timeout, `—` for a limit whose value is missing), and the two gates that must UNMOUNT it
 * rather than hide it (below `md`, and remote).
 */

const HEALTH_LOCAL = {
  version: '0.1.3',
  repoRoot: '/srv/cezar',
  repo: { root: '/srv/cezar', branch: 'main' },
  checks: [],
  defaultRunner: 'claude',
  capabilities: { localHandoff: true, terminal: false, followups: false, singleProject: false, automations: false },
}

function sample(over: Partial<HostUsage> = {}): HostUsage {
  return {
    sampledAt: '2026-09-20T00:00:00.000Z',
    cpuCount: 8,
    memTotalBytes: 32 * 1024 ** 3,
    memUsedBytes: 12 * 1024 ** 3,
    memAvailableBytes: 20 * 1024 ** 3,
    ...over,
  }
}

class FakeSocket {
  static instances: FakeSocket[] = []
  /** Never reset: the app-wide socket outlives a test whose cleanup lands inside its idle grace. */
  static all: FakeSocket[] = []
  readyState = 0
  sent: string[] = []
  private handlers = new Map<string, Set<(event: unknown) => void>>()

  constructor(_url: string) {
    FakeSocket.instances.push(this)
    FakeSocket.all.push(this)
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
  }

  open(): void {
    this.readyState = 1
    this.fire('open', {})
  }

  /** The hub's refusal for a topic this origin is not trusted for: an error frame, then silence. */
  refuse(topic: string): void {
    this.fire('message', {
      data: JSON.stringify({ type: 'error', topic, error: 'forbidden topic' }),
    })
  }

  private fire(name: string, event: unknown): void {
    for (const handler of this.handlers.get(name) ?? []) handler(event)
  }
}

/** Pushes one sample into the store the way a writer would, so the widget renders real data. */
let pushFrame: ((value: HostUsage) => void) | undefined

function Seed({ samples }: { samples: HostUsage[] }) {
  const store = useHostUsageStore()
  pushFrame = (value) => store?.push(value, Date.now(), 'root')
  for (const [index, value] of samples.entries()) {
    store?.push(value, Date.now() + index, 'root')
  }
  return null
}

function wrapper(samples: HostUsage[] = []) {
  const client = createQueryClient()
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={client}>
        <HostUsageProvider>
          <MemoryRouter>
            <Seed samples={samples} />
            {children}
          </MemoryRouter>
        </HostUsageProvider>
      </QueryClientProvider>
    )
  }
}

function stubViewport(desktop: boolean): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: desktop,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }))
}

const json = (payload: unknown): Response =>
  new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } })

function serve(health = HEALTH_LOCAL, hostSample?: () => HostUsage): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/v1/health')) return json(health)
      if (hostSample !== undefined && url.includes('/api/v1/workspace/host-usage')) {
        return json(hostSample())
      }
      throw new Error(`unexpected fetch: ${url}`)
    }),
  )
}

beforeEach(() => {
  FakeSocket.instances = []
  vi.stubGlobal('WebSocket', FakeSocket)
  stubViewport(true)
  serve()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('HostUsageWidget', () => {
  it('shows labelled CPU and RAM meters with percentages, linked to Resources', async () => {
    render(<HostUsageWidget />, {
      wrapper: wrapper([
        sample({ cpuPct: 38.4, sampledAt: '2026-09-20T00:00:00.000Z' }),
        sample({ cpuPct: 41.2, sampledAt: '2026-09-20T00:00:02.000Z' }),
      ]),
    })

    await waitFor(() => expect(screen.getByText('41%')).toBeTruthy())
    expect(screen.getByText('CPU')).toBeTruthy()
    expect(screen.getByText('RAM')).toBeTruthy()
    expect(screen.getByText('38%')).toBeTruthy()
    const cpuBar = document.querySelector('[data-slot="host-usage-widget-cpu-bar"]')
    expect(cpuBar?.getAttribute('aria-valuenow')).toBe('41')
    expect(cpuBar?.getAttribute('data-level')).toBe('ok')
    const row = document.querySelector('[data-slot="host-usage-widget"]')
    expect(row?.getAttribute('data-frames')).toBe('2')
    expect(row?.closest('a')?.getAttribute('href')).toBe('/settings/resources')
    expect(row?.getAttribute('aria-label')).toContain('CPU 41%')
    expect(row?.getAttribute('aria-label')).toContain('RAM 38% (12.0/32.0 GB)')
  })

  it('keeps the whole glance on ONE line - the GB pair rides the tooltip, not a second row', async () => {
    render(<HostUsageWidget />, { wrapper: wrapper([sample({ cpuPct: 41.2 })]) })

    await waitFor(() => expect(screen.getByText('41%')).toBeTruthy())
    expect(screen.queryByText('12.0/32.0 GB')).toBeNull()
    const row = document.querySelector('[data-slot="host-usage-widget"]')
    expect(row?.getAttribute('title')).toBe('CPU 41%, RAM 38% (12.0/32.0 GB)')
    expect(row?.getAttribute('aria-label')).toBe(
      'Machine usage: CPU 41%, RAM 38% (12.0/32.0 GB). Open Settings, Resources.',
    )
    const cls = row?.getAttribute('class') ?? ''
    expect(cls).toContain('grid-cols-[auto_minmax(0,1fr)_auto_auto_minmax(0,1fr)_auto]')
    expect(cls).not.toMatch(/\bgap-y-/)
  })

  it('flags memory pressure: amber past 80 %, red past 90 %', async () => {
    render(<HostUsageWidget />, {
      wrapper: wrapper([
        sample({ cpuPct: 85, memUsedBytes: 30.4 * 1024 ** 3, memTotalBytes: 32 * 1024 ** 3 }),
      ]),
    })

    await waitFor(() => expect(screen.getByText('95%')).toBeTruthy())
    expect(
      document.querySelector('[data-slot="host-usage-widget-ram-bar"]')?.getAttribute('data-level'),
    ).toBe('critical')
    expect(
      document.querySelector('[data-slot="host-usage-widget-cpu-bar"]')?.getAttribute('data-level'),
    ).toBe('warn')
  })

  it('reads `sampling…` before the first CPU point', async () => {
    render(<HostUsageWidget />, { wrapper: wrapper([sample()]) })
    await waitFor(() => expect(screen.getByText('sampling…')).toBeTruthy())
    expect(
      document.querySelector('[data-slot="host-usage-widget-cpu-bar"]')?.hasAttribute('aria-valuenow'),
    ).toBe(false)
  })

  it('names effective cores in the tooltip and shows — for a cgroup limit with no CPU value', async () => {
    render(<HostUsageWidget />, {
      wrapper: wrapper([
        sample({
          cpuCount: 8,
          cpuPct: 31,
          container: { source: 'cgroup-v2', cpuQuotaCores: 6, memLimitBytes: 8 * 1024 ** 3 },
          hostCpuCount: 8,
        }),
      ]),
    })

    await waitFor(() =>
      expect(document.querySelector('[data-slot="host-usage-widget-cpu"]')?.textContent).toBe('—'),
    )
    expect(document.querySelector('[data-slot="host-usage-widget-mem-pct"]')?.textContent).toBe('—')
    expect(document.querySelector('[data-slot="host-usage-widget"]')?.getAttribute('title')).toBe(
      'CPU — of 6 CPU, RAM — (— / 8.0 GB)',
    )
    expect(screen.queryByText('31%')).toBeNull()
  })

  it('flips to `stale` after the re-armed timeout, and back on the next frame', async () => {
    vi.useFakeTimers()
    render(<HostUsageWidget />, {
      wrapper: wrapper([sample({ cpuPct: 12, sampledAt: '2026-09-20T00:00:00.000Z' })]),
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(screen.getByText('12%')).toBeTruthy()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(HOST_WIDGET_STALE_MS + 5_000)
    })
    expect(screen.getAllByText('stale')).toHaveLength(2)
    expect(
      document.querySelector('[data-slot="host-usage-widget-cpu-bar"]')?.hasAttribute('aria-valuenow'),
    ).toBe(false)

    act(() => {
      pushFrame?.(sample({ cpuPct: 33, sampledAt: '2026-09-20T00:00:10.000Z' }))
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(screen.getByText('33%')).toBeTruthy()
    expect(screen.queryByText('stale')).toBeNull()
  })

  it('survives a back-to-back burst of frames without React #185 (telemetry 21762d83)', async () => {
    render(<HostUsageWidget />, { wrapper: wrapper([sample({ cpuPct: 12 })]) })
    await waitFor(() => expect(screen.getByText('12%')).toBeTruthy())

    const actEnvironment = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false
    let clock = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => (clock += 2_000))
    try {
      for (let index = 1; index <= 80; index++) {
        pushFrame?.(sample({ cpuPct: 50, sampledAt: new Date(Date.UTC(2026, 8, 20, 0, 0, index * 2)).toISOString() }))
        await Promise.resolve()
      }
    } finally {
      vi.restoreAllMocks()
      ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = actEnvironment
    }
    await waitFor(() => expect(screen.getByText('50%')).toBeTruthy())
  })

  it('keeps updating from the route when the hub refuses the host topic (#1363)', async () => {
    let reads = 0
    serve(HEALTH_LOCAL, () => {
      reads += 1
      return sample({ cpuPct: 20 + reads, sampledAt: new Date(Date.UTC(2026, 8, 20, 0, 0, reads * 2)).toISOString() })
    })
    render(<HostUsageWidget />, { wrapper: wrapper() })

    await waitFor(() => {
      act(() => {
        for (const socket of FakeSocket.all) {
          if (socket.readyState === 0) socket.open()
          socket.refuse('host')
        }
      })
      expect(reads).toBeGreaterThan(0)
    })

    await waitFor(() => expect(screen.getByText('21%')).toBeTruthy())
    await waitFor(() => expect(screen.getByText('22%')).toBeTruthy(), { timeout: 4_000 })
    expect(screen.queryByText('stale')).toBeNull()
  })

  it('is unmounted below md, where the sidebar column is not even in flow', async () => {
    stubViewport(false)
    render(<HostUsageWidget />, { wrapper: wrapper([sample({ cpuPct: 12 })]) })
    await waitFor(() => expect(document.querySelector('[data-slot="host-usage-widget"]')).toBeNull())
    expect(FakeSocket.instances).toHaveLength(0)
  })

  it('is unmounted in remote, where the card owns the route read', async () => {
    serve({
      ...HEALTH_LOCAL,
      capabilities: { ...HEALTH_LOCAL.capabilities, localHandoff: false },
    })
    render(<HostUsageWidget />, { wrapper: wrapper([sample({ cpuPct: 12 })]) })
    await waitFor(() => expect(document.querySelector('[data-slot="host-usage-widget"]')).toBeNull())
    expect(FakeSocket.instances).toHaveLength(0)
  })
})
