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

describe('useGlobalEvents — reconnect without waiting (relay incident 2026-11-15)', () => {
  afterEach(() => connectionStatus.opened())

  it('counts each failed attempt and clears the count once the stream opens', () => {
    vi.useFakeTimers()
    const { source } = mount()
    source.open()
    source.drop()
    source.drop()
    expect(connectionStatus.attempt()).toBe(2)
    expect(dashboardLive.isConnected()).toBe(false)
    source.open()
    expect(connectionStatus.attempt()).toBe(0)
    expect(dashboardLive.isConnected()).toBe(true)
  })

  it('a stalled stream reopens within a minute and counts as an attempt', () => {
    vi.useFakeTimers()
    const { source } = mount()
    source.open()
    act(() => vi.advanceTimersByTime(50_000))
    expect(FakeEventSource.instances).toHaveLength(2)
    expect(source.closeCount).toBe(1)
    expect(connectionStatus.attempt()).toBe(1)
    FakeEventSource.last.open()
    expect(dashboardLive.isConnected()).toBe(true)
  })

  it('the network coming back reopens a dropped stream at once, not after the backoff', () => {
    vi.useFakeTimers()
    const { source } = mount()
    source.open()
    source.fail()
    expect(FakeEventSource.instances).toHaveLength(1)
    act(() => { window.dispatchEvent(new Event('online')) })
    expect(FakeEventSource.instances).toHaveLength(2)
    act(() => vi.advanceTimersByTime(5_000))
    expect(FakeEventSource.instances).toHaveLength(2)
  })

  it('the network coming back leaves a live stream alone', () => {
    const { source } = mount()
    source.open()
    act(() => { window.dispatchEvent(new Event('online')) })
    expect(FakeEventSource.instances).toHaveLength(1)
  })

  it('a foreground return to a stream silent past a ping reopens it at once', () => {
    vi.useFakeTimers()
    const { source } = mount()
    source.open()
    vi.setSystemTime(Date.now() + RETURN_SILENCE_MS + 1)
    setVisibility('hidden')
    setVisibility('visible')
    expect(source.closeCount).toBe(1)
    expect(FakeEventSource.instances).toHaveLength(2)
  })

  it('a foreground return to a stream that heard a ping recently keeps it', () => {
    vi.useFakeTimers()
    const { source } = mount()
    source.open()
    setVisibility('hidden')
    act(() => vi.advanceTimersByTime(10_000))
    source.emit('ping', '')
    setVisibility('visible')
    expect(FakeEventSource.instances).toHaveLength(1)
  })

  it('Retry now reopens the stream immediately and asks health again', async () => {
    vi.useFakeTimers()
    const { source } = mount()
    source.open()
    source.fail()
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    act(() => connectionStatus.reconnectNow())
    expect(FakeEventSource.instances).toHaveLength(2)
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.health })
    FakeEventSource.last.open()
    expect(dashboardLive.isConnected()).toBe(true)
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.runs.all })
  })

  it('Retry now does nothing once the stream is unmounted', () => {
    const { source, unmount } = mount()
    source.open()
    unmount()
    act(() => connectionStatus.reconnectNow())
    expect(FakeEventSource.instances).toHaveLength(1)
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

describe('useGlobalEvents — polling while the stream is down', () => {
  it('reconciles on a timer while a visible stream stays down, and not while it is live', () => {
    vi.useFakeTimers()
    const { source } = mount()
    source.open()
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    for (let i = 0; i < 6; i++) {
      act(() => vi.advanceTimersByTime(15_000))
      source.emit('ping', '')
    }
    expect(invalidate).not.toHaveBeenCalled()

    source.fail()
    act(() => vi.advanceTimersByTime(POLL_WHILE_DOWN_MS + 10_000))
    expect(invalidate).toHaveBeenCalled()
  })
})

describe('useGlobalEvents — probing plain HTTP when the stream drops', () => {
  afterEach(() => connectionStatus.requestSettled(false))

  it('asks once, so an answer from before the drop does not keep saying "paused"', async () => {
    vi.useFakeTimers()
    const { source } = mount()
    source.open()
    connectionStatus.requestSettled(true)
    vi.mocked(fetch).mockRejectedValue(new TypeError('Failed to fetch'))
    source.drop()
    source.drop()
    expect(fetch).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(PROBE_DELAY_MS))
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(String(vi.mocked(fetch).mock.calls[0]?.[0])).toContain('/health')
    await act(async () => {})
    expect(connectionStatus.answering()).toBe(false)

    act(() => vi.advanceTimersByTime(PROBE_WHILE_DOWN_MS))
    source.drop()
    act(() => vi.advanceTimersByTime(PROBE_DELAY_MS))
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('sends no probe for a blip the stream recovers from at once', () => {
    vi.useFakeTimers()
    const { source } = mount()
    source.open()
    source.drop()
    source.open()
    act(() => vi.advanceTimersByTime(PROBE_DELAY_MS))
    expect(fetch).not.toHaveBeenCalled()
  })
})
