import { act } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { RECONCILE_TIMEOUT_MS, useGlobalEvents } from './global-events'
import { queryKeys, workspaceQueryKeys } from './queries'
import { installGlobalEventsHooks, FakeEventSource, client, mount, setVisibility, invalidatedKeys } from './global-events-test-helpers'

installGlobalEventsHooks()

describe('useGlobalEvents — reconcile doctrine', () => {
  it('refetches when a hidden tab comes back', () => {
    const { source } = mount()
    source.open()
    const invalidate = vi.spyOn(client, 'invalidateQueries')

    setVisibility('hidden')
    expect(invalidate).not.toHaveBeenCalled()

    setVisibility('visible')
    expect(invalidatedKeys(invalidate)).toEqual(expect.arrayContaining([
      queryKeys.runs.all,
      workspaceQueryKeys.runsIndex,
      queryKeys.todos,
      queryKeys.health,
      queryKeys.worktrees,
      workspaceQueryKeys.providerStatus,
      ['run-history', 'default'],
      ['run-history-context', 'default'],
    ]))
  })

  it('reconciles ONCE when a tab comes back to a closed socket — on the reopened socket\'s open', () => {
    const { source } = mount()
    source.open()
    source.fail()
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    const runsReconciles = () =>
      invalidatedKeys(invalidate).filter((key) => JSON.stringify(key) === JSON.stringify(queryKeys.runs.all)).length

    setVisibility('hidden')
    setVisibility('visible')
    expect(FakeEventSource.instances).toHaveLength(2)
    expect(runsReconciles()).toBe(0)

    FakeEventSource.last.open()
    expect(runsReconciles()).toBe(1)
  })

  it('still reconciles once on a tab return when the reopened socket never opens', async () => {
    vi.useFakeTimers()
    const { source } = mount()
    source.open()
    source.fail()
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    const runsReconciles = () =>
      invalidatedKeys(invalidate).filter((key) => JSON.stringify(key) === JSON.stringify(queryKeys.runs.all)).length

    setVisibility('hidden')
    setVisibility('visible')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RECONCILE_TIMEOUT_MS - 1)
    })
    expect(runsReconciles()).toBe(0)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(runsReconciles()).toBe(1)
  })

  it('reconciles ONCE on a bfcache restore', () => {
    const { source } = mount()
    source.open()
    act(() => {
      window.dispatchEvent(new Event('pagehide'))
    })
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    const event = new Event('pageshow')
    Object.defineProperty(event, 'persisted', { value: true })
    act(() => {
      window.dispatchEvent(event)
    })
    FakeEventSource.last.open()

    const runsReconciles = invalidatedKeys(invalidate).filter(
      (key) => JSON.stringify(key) === JSON.stringify(queryKeys.runs.all),
    ).length
    expect(runsReconciles).toBe(1)
  })

  it('stops listening for visibility once unmounted', () => {
    const { unmount, source } = mount()
    source.open()
    const invalidate = vi.spyOn(client, 'invalidateQueries')

    unmount()
    setVisibility('hidden')
    setVisibility('visible')

    expect(invalidate).not.toHaveBeenCalled()
  })
})

describe('useGlobalEvents — recovery', () => {
  it('leaves an ordinary drop to the browser', () => {
    vi.useFakeTimers()
    const { source } = mount()
    source.open()

    source.drop()
    act(() => void vi.advanceTimersByTime(30_000))

    expect(FakeEventSource.instances).toHaveLength(1)
  })

  it('rebuilds a stream the browser gave up on', () => {
    vi.useFakeTimers()
    const { source } = mount()
    source.open()

    source.fail()
    expect(FakeEventSource.instances).toHaveLength(1)

    act(() => void vi.advanceTimersByTime(3_000))
    expect(FakeEventSource.instances).toHaveLength(2)

    const invalidate = vi.spyOn(client, 'invalidateQueries')
    FakeEventSource.last.open()
    expect(invalidate).toHaveBeenCalled()
  })

  it('does not reopen after unmount', () => {
    vi.useFakeTimers()
    const { unmount, source } = mount()
    source.fail()
    unmount()

    act(() => void vi.advanceTimersByTime(30_000))
    expect(FakeEventSource.instances).toHaveLength(1)
  })

  it('reopens a dead stream immediately when the tab comes back, without waiting out the backoff', () => {
    vi.useFakeTimers()
    const { source } = mount()
    source.open()
    source.fail()

    setVisibility('visible')

    expect(FakeEventSource.instances).toHaveLength(2)
    expect(FakeEventSource.last.readyState).toBe(0)

    act(() => void vi.advanceTimersByTime(30_000))
    expect(FakeEventSource.instances).toHaveLength(2)
  })
})
