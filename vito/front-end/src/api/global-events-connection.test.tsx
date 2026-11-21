import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useGlobalEvents } from './global-events'
import { installGlobalEventsHooks, FakeEventSource, usage, wrapper, mount, setVisibility } from './global-events-test-helpers'

installGlobalEventsHooks()

describe('useGlobalEvents — connection', () => {
  it('opens exactly one stream, at /api/v1/workspace/events', () => {
    mount()
    expect(FakeEventSource.instances).toHaveLength(1)
    expect(FakeEventSource.last.url).toBe('/api/v1/workspace/events?slim=1')
    expect(FakeEventSource.last.init).toEqual({ withCredentials: true })
  })

  it('closes the stream on unmount', () => {
    const { unmount, source } = mount()
    expect(source.closeCount).toBe(0)

    unmount()

    expect(source.closeCount).toBe(1)
    expect(source.readyState).toBe(2)
  })

  it('does not construct an EventSource where there is none', () => {
    vi.stubGlobal('EventSource', undefined)
    expect(() => renderHook(() => useGlobalEvents(usage), { wrapper })).not.toThrow()
    expect(FakeEventSource.instances).toHaveLength(0)
  })
})

describe('useGlobalEvents — liveness watchdog', () => {
  /**
   * The half-open socket: TCP is dead, `readyState` still says CONNECTING/OPEN, and no `error`
   * ever fires — so neither the CLOSED-gated reopen nor the visibility path can see it. The
   * records simply stop updating, in a tab that looks live. Nothing else refetches them (no
   * polling, five-minute staleTime, no refetch on focus), which is how a thread ends up showing
   * a finished task that is still running and refusing every action aimed at that record.
   */
  it('reopens a silently-dead socket that never reached CLOSED', () => {
    vi.useFakeTimers()
    mount()
    expect(FakeEventSource.instances).toHaveLength(1)

    act(() => vi.advanceTimersByTime(55_000))

    expect(FakeEventSource.instances).toHaveLength(2)
    expect(FakeEventSource.last.url).toBe('/api/v1/workspace/events?slim=1')
  })

  it('a keep-alive alone proves liveness — a quiet workspace is not a dead socket', () => {
    vi.useFakeTimers()
    const { source } = mount()

    act(() => vi.advanceTimersByTime(30_000))
    source.emit('ping', '')
    act(() => vi.advanceTimersByTime(30_000))
    source.emit('ping', '')
    act(() => vi.advanceTimersByTime(30_000))

    expect(FakeEventSource.instances).toHaveLength(1)
  })

  it('does not reopen while the tab is hidden — a throttled tab is expected to be quiet', () => {
    vi.useFakeTimers()
    mount()
    setVisibility('hidden')

    act(() => vi.advanceTimersByTime(60_000))

    expect(FakeEventSource.instances).toHaveLength(1)
  })

  it('stops the watchdog on unmount — no reopen after the effect is torn down', () => {
    vi.useFakeTimers()
    const { unmount } = mount()

    unmount()
    act(() => vi.advanceTimersByTime(60_000))

    expect(FakeEventSource.instances).toHaveLength(1)
  })
})
