import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { setApiScope } from '@open-mercato/cezar-api-client'
import type { RunRecord } from '@open-mercato/cezar-api-client'
import { parseRunEvent, HIDDEN_STREAM_GRACE_MS, RUN_EVENT_BATCH_MS, useRunEvents } from './run-events'

/**
 * Same doctrine as the global-stream suite: jsdom ships no EventSource, so the stub IS the test
 * double — it implements only what the hook touches and adds the one lever the hook cannot,
 * emitting a named frame.
 */
class FakeEventSource {
  static instances: FakeEventSource[] = []
  static get last(): FakeEventSource {
    const instance = FakeEventSource.instances.at(-1)
    if (!instance) throw new Error('no EventSource was constructed')
    return instance
  }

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

  /** One `event:`/`data:` frame. */
  emit(name: string, data: string): void {
    act(() => {
      for (const fn of this.listeners.get(name) ?? []) fn(new MessageEvent(name, { data }))
    })
  }
}

/** A wire line as the server stamps it: seq + ts + type + payload. */
const line = (seq: number, type: string, rest: Record<string, unknown> = {}) =>
  JSON.stringify({ seq, ts: '2026-07-14T12:00:00.000Z', type, ...rest })

beforeEach(() => {
  FakeEventSource.instances = []
  vi.useFakeTimers()
  vi.stubGlobal('EventSource', FakeEventSource)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

async function flushEvents(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(RUN_EVENT_BATCH_MS)
  })
}

describe('parseRunEvent', () => {
  it.each([
    { label: 'not JSON', data: 'nope{' },
    { label: 'an array', data: '[1,2]' },
    { label: 'null', data: 'null' },
    { label: 'no seq', data: '{"type":"stdout"}' },
    { label: 'seq not a number', data: '{"seq":"7","type":"stdout"}' },
    { label: 'no type', data: '{"seq":1}' },
    { label: 'empty type', data: '{"seq":1,"type":""}' },
  ])('rejects $label', ({ data }) => {
    expect(parseRunEvent(data)).toBeNull()
  })

  it('keeps the whole payload of a valid line', () => {
    expect(parseRunEvent(line(3, 'item.delta', { itemId: 'i1', field: 'text', delta: 'Hi' }))).toEqual({
      seq: 3,
      ts: '2026-07-14T12:00:00.000Z',
      type: 'item.delta',
      itemId: 'i1',
      field: 'text',
      delta: 'Hi',
    })
  })
})

describe('useRunEvents — subscription', () => {
  it('opens one stream at the run endpoint, and none without a run id', () => {
    renderHook(() => useRunEvents('run-1'))
    expect(FakeEventSource.instances).toHaveLength(1)
    expect(FakeEventSource.last.url).toBe('/api/v1/runs/run-1/events')
    expect(FakeEventSource.last.init).toEqual({ withCredentials: true })

    cleanup()
    renderHook(() => useRunEvents(undefined))
    expect(FakeEventSource.instances).toHaveLength(1)
  })

  it('opens the scoped endpoint when a project scope is active (multi-project, step 3.1)', () => {
    setApiScope('proj-a')
    try {
      renderHook(() => useRunEvents('run-1'))
      expect(FakeEventSource.last.url).toBe('/api/v1/p/proj-a/runs/run-1/events')
    } finally {
      setApiScope(null)
    }
  })

  it('collects BOTH wire vocabularies into one ordered list — v1 `run-event` and v2 `ui-event`', async () => {
    const { result } = renderHook(() => useRunEvents('run-1'))
    const source = FakeEventSource.last

    source.emit('run-event', line(1, 'stdout', { text: 'building…' }))
    source.emit('ui-event', line(2, 'item.started', { item: { kind: 'message', id: 'm1', role: 'assistant', text: '' } }))
    source.emit('ui-event', line(3, 'item.delta', { itemId: 'm1', field: 'text', delta: 'Hello' }))
    source.emit('run-event', line(4, 'token-usage', { tokensUsed: 42 }))
    await flushEvents()

    expect(result.current.map((event) => [event.seq, event.type])).toEqual([
      [1, 'stdout'],
      [2, 'item.started'],
      [3, 'item.delta'],
      [4, 'token-usage'],
    ])
  })

  it('coalesces run-record frames into one onRun on the batch flush', async () => {
    const runs: RunRecord[] = []
    renderHook(() => useRunEvents('run-1', { onRun: (run) => runs.push(run) }))
    const source = FakeEventSource.last
    const frame = (status: string): string => JSON.stringify({ id: 'run-1', steps: [], status })

    source.emit('run', frame('queued'))
    source.emit('run', frame('running'))
    expect(runs).toHaveLength(0)

    await flushEvents()
    expect(runs).toHaveLength(1)
    expect(runs[0]?.status).toBe('running')
  })

  it('reports a history-truncated frame and ignores a malformed one (#882)', () => {
    const frames: unknown[] = []
    renderHook(() => useRunEvents('run-1', { onTruncated: (frame) => frames.push(frame) }))
    const source = FakeEventSource.last

    source.emit('history-truncated', 'not json{')
    source.emit('history-truncated', '{"firstSeq":-1,"afterSeq":0}')
    source.emit('history-truncated', '{"firstSeq":400,"afterSeq":0}')

    expect(frames).toEqual([{ firstSeq: 400, afterSeq: 0 }])
  })

  it('survives a malformed frame — one bad line costs one line', async () => {
    const { result } = renderHook(() => useRunEvents('run-1'))
    const source = FakeEventSource.last

    source.emit('ui-event', 'not json{')
    source.emit('ui-event', '{"type":"item.started"}')
    source.emit('ui-event', line(1, 'plan.updated', { entries: [] }))
    await flushEvents()

    expect(result.current.map((event) => event.type)).toEqual(['plan.updated'])
  })

  it('reopens a CLOSED stream on return-to-visible; the replay dedups (#minor-run-sse-recovery)', async () => {
    const { result } = renderHook(() => useRunEvents('run-1'))
    const first = FakeEventSource.last
    first.emit('run-event', line(1, 'stdout', { text: 'a' }))
    await flushEvents()

    first.close()
    act(() => document.dispatchEvent(new Event('visibilitychange')))

    expect(FakeEventSource.instances).toHaveLength(2)
    const second = FakeEventSource.last
    second.emit('run-event', line(1, 'stdout', { text: 'a' }))
    second.emit('run-event', line(2, 'stdout', { text: 'b' }))
    await flushEvents()
    expect(result.current.map((event) => event.seq)).toEqual([1, 2])
  })
})

describe('useRunEvents — hidden tab releases its stream (#1753)', () => {
  const setVisibility = (state: 'visible' | 'hidden'): void => {
    Object.defineProperty(document, 'visibilityState', { value: state, configurable: true })
    act(() => document.dispatchEvent(new Event('visibilitychange')))
  }
  afterEach(() => setVisibility('visible'))

  it('closes after the grace, reopens on return and the replay dedups', async () => {
    const { result } = renderHook(() => useRunEvents('run-1'))
    const first = FakeEventSource.last
    first.emit('run-event', line(1, 'stdout', { text: 'a' }))
    await flushEvents()

    setVisibility('hidden')
    act(() => vi.advanceTimersByTime(HIDDEN_STREAM_GRACE_MS))
    expect(first.readyState).toBe(2)

    setVisibility('visible')
    expect(FakeEventSource.instances).toHaveLength(2)
    FakeEventSource.last.emit('run-event', line(1, 'stdout', { text: 'a' }))
    FakeEventSource.last.emit('run-event', line(2, 'stdout', { text: 'b' }))
    await flushEvents()
    expect(result.current.map((event) => event.seq)).toEqual([1, 2])
  })

  it('keeps the stream when the tab returns inside the grace', () => {
    renderHook(() => useRunEvents('run-1'))
    const first = FakeEventSource.last
    setVisibility('hidden')
    act(() => vi.advanceTimersByTime(HIDDEN_STREAM_GRACE_MS - 1))
    setVisibility('visible')
    act(() => vi.advanceTimersByTime(5_000))

    expect(first.readyState).not.toBe(2)
    expect(FakeEventSource.instances).toHaveLength(1)
  })
})

describe('useRunEvents — tab opened hidden (#1782)', () => {
  const hideSilently = (): void => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
  }
  afterEach(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
  })

  it('D: releases a stream mounted while hidden, with no visibilitychange', () => {
    hideSilently()
    renderHook(() => useRunEvents('run-1'))
    const first = FakeEventSource.last
    act(() => vi.advanceTimersByTime(HIDDEN_STREAM_GRACE_MS + 5_000))
    expect(first.readyState).toBe(2)
  })

  it('E: releases the new stream when the runId changes while hidden', () => {
    hideSilently()
    const { rerender } = renderHook(({ id }) => useRunEvents(id), { initialProps: { id: 'run-1' } })
    act(() => vi.advanceTimersByTime(HIDDEN_STREAM_GRACE_MS + 5_000))
    rerender({ id: 'run-2' })
    const second = FakeEventSource.last
    expect(second.url).toContain('run-2')
    act(() => vi.advanceTimersByTime(HIDDEN_STREAM_GRACE_MS + 5_000))
    expect(second.readyState).toBe(2)
  })

  it('arms the timer after a bfcache restore into a hidden document', () => {
    renderHook(() => useRunEvents('run-1'))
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
    act(() => vi.advanceTimersByTime(HIDDEN_STREAM_GRACE_MS + 5_000))
    expect(reopened.readyState).toBe(2)
  })
})

describe('useRunEvents — liveness watchdog (#424)', () => {
  it('reopens a silently-dead socket that never reached CLOSED, then dedups the replay', async () => {
    const { result } = renderHook(() => useRunEvents('run-1'))
    const first = FakeEventSource.last
    first.emit('run-event', line(1, 'stdout', { text: 'a' }))
    expect(first.readyState).toBe(0)

    act(() => {
      vi.advanceTimersByTime(55_000)
    })

    expect(FakeEventSource.instances).toHaveLength(2)
    const second = FakeEventSource.last
    second.emit('run-event', line(1, 'stdout', { text: 'a' }))
    second.emit('run-event', line(2, 'stdout', { text: 'b' }))
    await flushEvents()
    expect(result.current.map((event) => event.seq)).toEqual([1, 2])
  })

  it('keeps a quiet-but-alive socket open — a ping resets the staleness clock', () => {
    renderHook(() => useRunEvents('run-1'))
    const source = FakeEventSource.last

    act(() => vi.advanceTimersByTime(30_000))
    source.emit('ping', '')
    act(() => vi.advanceTimersByTime(30_000))
    source.emit('ping', '')
    act(() => vi.advanceTimersByTime(30_000))

    expect(FakeEventSource.instances).toHaveLength(1)
  })

  it('does not reopen while the tab is hidden — a throttled tab is expected to be quiet', () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    try {
      renderHook(() => useRunEvents('run-1'))
      expect(FakeEventSource.instances).toHaveLength(1)

      act(() => vi.advanceTimersByTime(60_000))

      expect(FakeEventSource.instances).toHaveLength(1)
    } finally {
      visibility.mockRestore()
    }
  })

  it('stops the watchdog on unmount — no reopen after the effect is torn down', () => {
    const { unmount } = renderHook(() => useRunEvents('run-1'))
    expect(FakeEventSource.instances).toHaveLength(1)

    unmount()
    act(() => vi.advanceTimersByTime(60_000))

    expect(FakeEventSource.instances).toHaveLength(1)
  })
})

describe('useRunEvents — seq dedup uses `>`', () => {
  it('drops the replayed prefix after a reconnect instead of duplicating it', async () => {
    const { result } = renderHook(() => useRunEvents('run-1'))
    const source = FakeEventSource.last

    source.emit('run-event', line(1, 'stdout', { text: 'a' }))
    source.emit('ui-event', line(2, 'turn.started', { turnId: 't1' }))

    source.emit('run-event', line(1, 'stdout', { text: 'a' }))
    source.emit('ui-event', line(2, 'turn.started', { turnId: 't1' }))
    source.emit('ui-event', line(3, 'turn.completed', { turnId: 't1', stopReason: 'end_turn' }))
    await flushEvents()

    expect(result.current.map((event) => event.seq)).toEqual([1, 2, 3])
  })

  it('accepts seq gaps — ephemeral deltas burn numbers that never replay', async () => {
    const { result } = renderHook(() => useRunEvents('run-1'))
    const source = FakeEventSource.last

    source.emit('ui-event', line(2, 'item.started', { item: { kind: 'reasoning', id: 'r1', text: '' } }))
    source.emit('ui-event', line(7, 'item.completed', { item: { kind: 'reasoning', id: 'r1', text: 'done' } }))
    await flushEvents()

    expect(result.current.map((event) => event.seq)).toEqual([2, 7])
  })

  it('drops a stale line at the high-water mark, not merely duplicates', async () => {
    const { result } = renderHook(() => useRunEvents('run-1'))
    const source = FakeEventSource.last

    source.emit('ui-event', line(5, 'turn.started', { turnId: 't1' }))
    source.emit('ui-event', line(5, 'turn.started', { turnId: 't1' }))
    source.emit('ui-event', line(4, 'stdout', { text: 'late' }))
    await flushEvents()

    expect(result.current).toHaveLength(1)
  })

  it('accepts an unseen late frame after history advances its file high-water mark', async () => {
    const { result, rerender } = renderHook(
      ({ afterSeq }: { afterSeq: number }) => useRunEvents('run-1', { afterSeq }),
      { initialProps: { afterSeq: 100 } },
    )
    const source = FakeEventSource.last

    source.emit('run-event', line(101, 'stdout', { text: 'first' }))
    source.emit('run-event', line(200, 'stdout', { text: 'second' }))
    await flushEvents()

    rerender({ afterSeq: 300 })
    source.emit('ui-event', line(150, 'item.delta', {
      itemId: 'm1', field: 'text', delta: 'late-live',
    }))
    await flushEvents()

    expect(result.current.map(({ seq }) => seq)).toEqual([101, 200, 150])
  })
})

describe('useRunEvents — compaction handoff', () => {
  it('labels a coalesced delta with its newest sequence', async () => {
    const { result } = renderHook(() => useRunEvents('run-1', {
      compactWhenOver: 10,
      compactAt: 100,
    }))
    const source = FakeEventSource.last

    source.emit('ui-event', line(1, 'item.delta', {
      itemId: 'm1', field: 'text', delta: 'a',
    }))
    source.emit('ui-event', line(3, 'item.delta', {
      itemId: 'm1', field: 'text', delta: 'b',
    }))
    await flushEvents()

    expect(result.current).toHaveLength(1)
    expect(result.current[0]).toMatchObject({ seq: 3, delta: 'ab' })
  })

  it('keeps coalesced deltas ordered around unrelated events', async () => {
    const { result } = renderHook(() => useRunEvents('run-1', { compactAt: 100 }))
    const source = FakeEventSource.last

    source.emit('ui-event', line(1, 'item.delta', {
      itemId: 'm1', field: 'text', delta: 'a',
    }))
    source.emit('run-event', line(2, 'stdout', { text: 'tool output' }))
    source.emit('ui-event', line(3, 'item.delta', {
      itemId: 'm1', field: 'text', delta: 'b',
    }))
    await flushEvents()

    expect(result.current.map(({ seq }) => seq)).toEqual([2, 3])
    expect(result.current[1]).toMatchObject({ type: 'item.delta', delta: 'ab' })
  })

  it('does not evict live events while compaction is still pending', async () => {
    let resolveCompaction!: (coveredSeqs: readonly number[] | false) => void
    const compaction = new Promise<readonly number[] | false>((resolve) => {
      resolveCompaction = resolve
    })
    const { result } = renderHook(() => useRunEvents('run-1', {
      compactWhenOver: 2,
      compactAt: 1,
      onCompact: () => compaction,
    }))
    const source = FakeEventSource.last

    source.emit('run-event', line(1, 'stdout', { text: 'a' }))
    source.emit('run-event', line(2, 'stdout', { text: 'b' }))
    source.emit('run-event', line(3, 'stdout', { text: 'c' }))
    await flushEvents()

    expect(result.current.map(({ seq }) => seq)).toEqual([1, 2, 3])
    resolveCompaction([1])
    await vi.waitFor(() => expect(result.current.map(({ seq }) => seq)).toEqual([2, 3]))
  })

  it('does not truncate live events when compaction has no durable coverage', async () => {
    const onCompact = vi.fn(async () => [])
    const { result } = renderHook(() => useRunEvents('run-1', {
      compactWhenOver: 2,
      compactAt: 1,
      onCompact,
    }))
    const source = FakeEventSource.last

    act(() => {
      for (let seq = 1; seq <= 5_001; seq += 1) {
        source.emit('ui-event', line(seq, 'item.delta', {
          itemId: 'message-1',
          field: 'text',
          delta: 'x',
        }))
      }
    })
    await flushEvents()
    await vi.waitFor(() => expect(onCompact).toHaveBeenCalled())

    expect(result.current).toHaveLength(1)
    expect(result.current[0]?.delta).toHaveLength(5_001)
    source.emit('ui-event', line(5_002, 'item.delta', {
      itemId: 'message-1',
      field: 'text',
      delta: 'y',
    }))
    await flushEvents()
    expect(onCompact).toHaveBeenCalledTimes(1)
  })
})

describe('useRunEvents — history-truncated (#882)', () => {
  it('reports the gap and keeps the events on both sides of it', async () => {
    const onTruncated = vi.fn()
    const { result } = renderHook(() => useRunEvents('run-1', { onTruncated }))
    const source = FakeEventSource.last

    source.emit('run-event', line(2, 'stdout', { text: 'before' }))
    source.emit('history-truncated', JSON.stringify({ firstSeq: 50, afterSeq: 2 }))
    source.emit('run-event', line(50, 'stdout', { text: 'after' }))
    await flushEvents()

    expect(onTruncated).toHaveBeenCalledExactlyOnceWith({ firstSeq: 50, afterSeq: 2 })
    expect(result.current.map(({ seq }) => seq)).toEqual([2, 50])
  })

  it('ignores a malformed frame and a frame from a replaced socket', () => {
    const onTruncated = vi.fn()
    renderHook(() => useRunEvents('run-1', { onTruncated }))
    const first = FakeEventSource.last

    first.emit('history-truncated', 'nope{')
    first.emit('history-truncated', JSON.stringify({ firstSeq: 'x', afterSeq: 0 }))
    first.close()
    act(() => document.dispatchEvent(new Event('visibilitychange')))
    first.emit('history-truncated', JSON.stringify({ firstSeq: 50, afterSeq: 0 }))

    expect(FakeEventSource.instances).toHaveLength(2)
    expect(onTruncated).not.toHaveBeenCalled()
  })

  it('counts the frame as liveness', () => {
    renderHook(() => useRunEvents('run-1'))
    const source = FakeEventSource.last

    act(() => vi.advanceTimersByTime(30_000))
    source.emit('history-truncated', JSON.stringify({ firstSeq: 50, afterSeq: 0 }))
    act(() => vi.advanceTimersByTime(30_000))

    expect(FakeEventSource.instances).toHaveLength(1)
  })
})

describe('useRunEvents — lifecycle', () => {
  it('closes the stream on unmount', () => {
    const { unmount } = renderHook(() => useRunEvents('run-1'))
    const source = FakeEventSource.last
    expect(source.closeCount).toBe(0)

    unmount()
    expect(source.closeCount).toBe(1)
    expect(source.readyState).toBe(2)
  })

  it('resets the list and resubscribes when the run id changes', async () => {
    const { result, rerender } = renderHook(({ id }: { id: string }) => useRunEvents(id), {
      initialProps: { id: 'run-1' },
    })
    const first = FakeEventSource.last
    first.emit('ui-event', line(9, 'session.ended', { reason: 'end_turn' }))
    await flushEvents()
    expect(result.current).toHaveLength(1)

    rerender({ id: 'run-2' })

    expect(first.closeCount).toBe(1)
    expect(FakeEventSource.last.url).toBe('/api/v1/runs/run-2/events')
    expect(result.current).toEqual([])

    FakeEventSource.last.emit('run-event', line(1, 'stdout', { text: 'fresh' }))
    await flushEvents()
    expect(result.current.map((event) => event.seq)).toEqual([1])
  })

  it('renders empty where there is no EventSource at all (prerender, bare jsdom)', () => {
    vi.stubGlobal('EventSource', undefined)
    const { result } = renderHook(() => useRunEvents('run-1'))
    expect(result.current).toEqual([])
    expect(FakeEventSource.instances).toHaveLength(0)
  })

  it('closes on pagehide and reopens on a bfcache restore, deduping the replay', async () => {
    const { result } = renderHook(() => useRunEvents('run-1'))
    const first = FakeEventSource.last
    first.emit('run-event', line(1, 'stdout', { text: 'before' }))
    await flushEvents()

    act(() => {
      window.dispatchEvent(new Event('pagehide'))
    })
    expect(first.closeCount).toBe(1)

    const pageshow = new Event('pageshow')
    Object.defineProperty(pageshow, 'persisted', { value: true })
    act(() => {
      window.dispatchEvent(pageshow)
    })

    const second = FakeEventSource.last
    expect(second).not.toBe(first)
    expect(second.url).toBe('/api/v1/runs/run-1/events?afterSeq=1')
    second.emit('run-event', line(1, 'stdout', { text: 'before' }))
    second.emit('run-event', line(2, 'stdout', { text: 'after' }))
    await flushEvents()
    expect(result.current.map((event) => event.seq)).toEqual([1, 2])
  })
})
