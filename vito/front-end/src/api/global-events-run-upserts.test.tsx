import { act } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useGlobalEvents } from './global-events'
import { setApiScope } from '@open-mercato/cezar-api-client'
import { queryKeys } from './queries'
import { RUN_EVENT_BATCH_MS } from './run-events'
import type { ApiRun, RunRecord } from '@open-mercato/cezar-api-client'
import { installGlobalEventsHooks, runRecord, SAMPLE, stampedRun, slimRun, flushRunEvents, client, usage, mount, json, deferredResponse } from './global-events-test-helpers'

installGlobalEventsHooks()

describe('useGlobalEvents — run events', () => {
  it('upserts a run into the list cache without refetching', async () => {
    client.setQueryData<ApiRun[]>(queryKeys.runs.list(), [])
    const { source } = mount()

    source.emit('run', stampedRun(runRecord('r1', { status: 'queued' })))
    await flushRunEvents()

    expect(client.getQueryData<ApiRun[]>(queryKeys.runs.list())).toEqual([
      runRecord('r1', { status: 'queued' }),
    ])
    expect(fetch).not.toHaveBeenCalled()
  })

  it('updates in place on a second event for the same run — no duplicate row', async () => {
    client.setQueryData<ApiRun[]>(queryKeys.runs.list(), [])
    const { source } = mount()

    source.emit('run', stampedRun(runRecord('r1', { status: 'queued' })))
    source.emit('run', stampedRun(runRecord('r1', { status: 'running', tokensUsed: 42 })))
    source.emit('run', stampedRun(runRecord('r1', { status: 'done', tokensUsed: 99 })))
    await flushRunEvents()

    const list = client.getQueryData<ApiRun[]>(queryKeys.runs.list())
    expect(list).toHaveLength(1)
    expect(list?.[0]?.status).toBe('done')
    expect(list?.[0]?.tokensUsed).toBe(99)
  })

  it('patches a run detail cache that exists, and creates none that does not', async () => {
    client.setQueryData<ApiRun>(queryKeys.runs.detail('r1'), { ...runRecord('r1'), usage: SAMPLE })
    const { source } = mount()

    source.emit('run', stampedRun(runRecord('r1', { status: 'done' })))
    source.emit('run', stampedRun(runRecord('r2', { status: 'done' })))
    await flushRunEvents()

    const detail = client.getQueryData<ApiRun>(queryKeys.runs.detail('r1'))
    expect(detail?.status).toBe('done')
    expect(detail?.usage).toEqual(SAMPLE)
    expect(client.getQueryData(queryKeys.runs.detail('r2'))).toBeUndefined()
  })

  it('patches a cached row and detail from a slim frame, keeping what the frame leaves out', async () => {
    const steps: RunRecord['steps'] = [{ id: 'agent', name: 'agent', kind: 'agent', status: 'running', iterations: 1, tokensUsed: 5 }]
    const cached = runRecord('r1', { task: 'the prompt', steps, activity: 'monitoring', error: 'old' })
    client.setQueryData<ApiRun[]>(queryKeys.runs.list(), [cached])
    client.setQueryData<ApiRun>(queryKeys.runs.detail('r1'), { ...cached, usage: SAMPLE })
    const { source } = mount()

    source.emit('run', slimRun(runRecord('r1', { status: 'done', tokensUsed: 7 })))
    await flushRunEvents()

    for (const row of [
      client.getQueryData<ApiRun[]>(queryKeys.runs.list())?.[0],
      client.getQueryData<ApiRun>(queryKeys.runs.detail('r1')),
    ]) {
      expect(row).toMatchObject({ status: 'done', tokensUsed: 7, task: 'the prompt', steps })
      expect(row).not.toHaveProperty('activity')
      expect(row).not.toHaveProperty('error')
    }
    expect(client.getQueryData<ApiRun>(queryKeys.runs.detail('r1'))?.usage).toEqual(SAMPLE)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('fetches one run for a slim frame about a run the list never held, and inserts it as a row', async () => {
    vi.useFakeTimers()
    client.setQueryData<ApiRun[]>(queryKeys.runs.list(), [runRecord('r0')])
    vi.mocked(fetch).mockResolvedValueOnce(json(runRecord('r1', { status: 'queued', task: 'fetched' })))
    const { source } = mount()

    source.emit('run', slimRun(runRecord('r1', { status: 'queued' })))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RUN_EVENT_BATCH_MS + 5)
    })

    expect(fetch).toHaveBeenCalledTimes(1)
    expect(String(vi.mocked(fetch).mock.calls[0]?.[0])).toContain('/runs/r1')
    expect(client.getQueryData<ApiRun[]>(queryKeys.runs.list())?.map((row) => row.id))
      .toEqual(['r0', 'r1'])
  })

  it('asks for a new run once, however many slim frames it emits', async () => {
    vi.useFakeTimers()
    client.setQueryData<ApiRun[]>(queryKeys.runs.list(), [runRecord('r0')])
    const deferred = deferredResponse()
    vi.mocked(fetch).mockReturnValueOnce(deferred.promise)
    const { source } = mount()

    for (const status of ['queued', 'running', 'running'] as const) {
      source.emit('run', slimRun(runRecord('r1', { status })))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(RUN_EVENT_BATCH_MS + 5)
      })
    }

    expect(fetch).toHaveBeenCalledTimes(1)
    await act(async () => deferred.resolve(json(runRecord('r1', { status: 'running' }))))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(client.getQueryData<ApiRun[]>(queryKeys.runs.list())?.map((row) => row.id))
      .toEqual(['r0', 'r1'])
  })

  it('keeps a fetched unknown run on the list it arrived under, not the scope active at resolution', async () => {
    vi.useFakeTimers()
    setApiScope('project-a')
    const projectAKey = queryKeys.runs.list()
    client.setQueryData<ApiRun[]>(projectAKey, [runRecord('r0')])
    const deferred = deferredResponse()
    vi.mocked(fetch).mockReturnValueOnce(deferred.promise)
    const { source } = mount()

    source.emit('run', slimRun(runRecord('r1', { status: 'queued' }), 'project-a'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RUN_EVENT_BATCH_MS + 5)
    })
    setApiScope('project-b')
    const projectBKey = queryKeys.runs.list()
    client.setQueryData<ApiRun[]>(projectBKey, [runRecord('b0')])

    await act(async () => deferred.resolve(json(runRecord('r1', { status: 'queued', task: 'fetched' }))))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })

    expect(client.getQueryData<ApiRun[]>(projectAKey)?.map((row) => row.id)).toEqual(['r0', 'r1'])
    expect(client.getQueryData<ApiRun[]>(projectBKey)?.map((row) => row.id)).toEqual(['b0'])
  })

  it('applies a newer frame that arrives while the unknown run is still hydrating', async () => {
    vi.useFakeTimers()
    client.setQueryData<ApiRun[]>(queryKeys.runs.list(), [runRecord('r0')])
    const deferred = deferredResponse()
    vi.mocked(fetch).mockReturnValueOnce(deferred.promise)
    const { source } = mount()

    source.emit('run', slimRun(runRecord('r1', { status: 'queued' })))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RUN_EVENT_BATCH_MS + 5)
    })
    source.emit('run', slimRun(runRecord('r1', { status: 'done' })))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RUN_EVENT_BATCH_MS + 5)
    })

    const steps: RunRecord['steps'] = [{ id: 'agent', name: 'agent', kind: 'agent', status: 'running', iterations: 1, tokensUsed: 0 }]
    await act(async () => deferred.resolve(json(runRecord('r1', { status: 'queued', task: 'fetched', steps }))))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })

    expect(client.getQueryData<ApiRun[]>(queryKeys.runs.list())?.find((row) => row.id === 'r1'))
      .toMatchObject({ status: 'done', task: 'fetched', steps })
  })
})
