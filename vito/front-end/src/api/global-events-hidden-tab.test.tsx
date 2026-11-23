import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useGlobalEvents } from './global-events'
import { workspaceQueryKeys } from './queries'
import { HIDDEN_STREAM_GRACE_MS } from './run-events'
import { installGlobalEventsHooks, FakeEventSource, client, usage, wrapper, mount, setVisibility } from './global-events-test-helpers'

installGlobalEventsHooks()

describe('useGlobalEvents — hidden tab releases its stream (#1753)', () => {
  it('closes the stream after the grace and reconnects with a reconcile on return', () => {
    vi.useFakeTimers()
    const { source } = mount()
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    setVisibility('hidden')

    act(() => vi.advanceTimersByTime(HIDDEN_STREAM_GRACE_MS - 1))
    expect(source.closeCount).toBe(0)
    act(() => vi.advanceTimersByTime(1))
    expect(source.closeCount).toBe(1)

    setVisibility('visible')
    expect(FakeEventSource.instances).toHaveLength(2)
    act(() => FakeEventSource.last.open())
    expect(invalidate).toHaveBeenCalled()
  })

  it('keeps the stream when the tab returns inside the grace', () => {
    vi.useFakeTimers()
    const { source } = mount()
    source.open()
    setVisibility('hidden')
    for (let waited = 0; waited < HIDDEN_STREAM_GRACE_MS - 1; waited += 10_000) {
      act(() => vi.advanceTimersByTime(Math.min(10_000, HIDDEN_STREAM_GRACE_MS - 1 - waited)))
      source.emit('ping', '{}')
    }
    setVisibility('visible')
    act(() => vi.advanceTimersByTime(5_000))

    expect(source.closeCount).toBe(0)
    expect(FakeEventSource.instances).toHaveLength(1)
  })

  it('keeps the stream in a hidden tab that still owes run notifications', () => {
    vi.useFakeTimers()
    vi.stubGlobal('Notification', Object.assign(function () {}, { permission: 'granted' }))
    client.setQueryData(workspaceQueryKeys.uiState, { notifications: { enabled: true } })
    const { source } = mount()
    setVisibility('hidden')
    act(() => vi.advanceTimersByTime(HIDDEN_STREAM_GRACE_MS + 5_000))

    expect(source.closeCount).toBe(0)
  })
})

describe('useGlobalEvents — tab opened hidden (#1782)', () => {
  const hideSilently = (): void => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
  }
  const grantNotifications = (): void => {
    vi.stubGlobal('Notification', Object.assign(function () {}, { permission: 'granted' }))
  }

  it('A: releases a stream mounted while hidden, with no visibilitychange', () => {
    vi.useFakeTimers()
    hideSilently()
    const { source } = mount()
    act(() => vi.advanceTimersByTime(HIDDEN_STREAM_GRACE_MS + 5_000))
    expect(source.closeCount).toBe(1)
  })

  it('B: releases the new stream when the url changes while hidden', () => {
    vi.useFakeTimers()
    hideSilently()
    let url = '/api/v1/workspace/events'
    const view = renderHook(() => useGlobalEvents(usage, url), { wrapper })
    act(() => vi.advanceTimersByTime(HIDDEN_STREAM_GRACE_MS + 5_000))
    url = '/api/v1/workspace/events?x=1'
    view.rerender()
    const second = FakeEventSource.last
    expect(second.url).toBe(url)
    act(() => vi.advanceTimersByTime(HIDDEN_STREAM_GRACE_MS + 5_000))
    expect(second.closeCount).toBe(1)
  })

  it('C: keeps the stream while permission is granted and uiState has not loaded, then honours it', () => {
    vi.useFakeTimers()
    grantNotifications()
    const { source } = mount()
    setVisibility('hidden')
    act(() => vi.advanceTimersByTime(HIDDEN_STREAM_GRACE_MS + 5_000))
    expect(source.closeCount).toBe(0)
    client.setQueryData(workspaceQueryKeys.uiState, { notifications: { enabled: true } })
    act(() => vi.advanceTimersByTime(HIDDEN_STREAM_GRACE_MS + 5_000))
    expect(source.closeCount).toBe(0)
    expect(FakeEventSource.instances).toHaveLength(1)
  })

  it('C2: releases once uiState loads with notifications off', () => {
    vi.useFakeTimers()
    grantNotifications()
    const { source } = mount()
    setVisibility('hidden')
    act(() => vi.advanceTimersByTime(HIDDEN_STREAM_GRACE_MS + 5_000))
    expect(source.closeCount).toBe(0)
    client.setQueryData(workspaceQueryKeys.uiState, { notifications: { enabled: false } })
    act(() => vi.advanceTimersByTime(HIDDEN_STREAM_GRACE_MS + 5_000))
    expect(source.closeCount).toBe(1)
  })

  it('releases without waiting for uiState when permission is not granted', () => {
    vi.useFakeTimers()
    vi.stubGlobal('Notification', Object.assign(function () {}, { permission: 'default' }))
    const { source } = mount()
    setVisibility('hidden')
    act(() => vi.advanceTimersByTime(HIDDEN_STREAM_GRACE_MS + 5_000))
    expect(source.closeCount).toBe(1)
  })

  it('arms the timer after a bfcache restore into a hidden document', () => {
    vi.useFakeTimers()
    const { source } = mount()
    act(() => {
      window.dispatchEvent(new Event('pagehide'))
    })
    hideSilently()
    const event = new Event('pageshow')
    Object.defineProperty(event, 'persisted', { value: true })
    act(() => {
      window.dispatchEvent(event)
    })
    const reopened = FakeEventSource.last
    expect(reopened).not.toBe(source)
    act(() => vi.advanceTimersByTime(HIDDEN_STREAM_GRACE_MS + 5_000))
    expect(reopened.closeCount).toBe(1)
  })
})

describe('useGlobalEvents — back/forward cache', () => {
  function firePageShow(persisted: boolean): void {
    const event = new Event('pageshow')
    Object.defineProperty(event, 'persisted', { value: persisted })
    act(() => {
      window.dispatchEvent(event)
    })
  }

  it('closes the stream when the document is navigated away (pagehide)', () => {
    const { source } = mount()

    act(() => {
      window.dispatchEvent(new Event('pagehide'))
    })

    expect(source.closeCount).toBe(1)
  })

  it('reopens the stream when the document is restored from bfcache', () => {
    mount()

    act(() => {
      window.dispatchEvent(new Event('pagehide'))
    })
    firePageShow(true)

    expect(FakeEventSource.instances).toHaveLength(2)
    expect(FakeEventSource.last.url).toBe('/api/v1/workspace/events?slim=1')
  })

  it('does nothing on the pageshow of a normal load', () => {
    mount()

    firePageShow(false)

    expect(FakeEventSource.instances).toHaveLength(1)
  })
})
