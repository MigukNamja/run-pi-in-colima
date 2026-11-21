import { act } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useGlobalEvents } from './global-events'
import { setApiScope } from '@open-mercato/cezar-api-client'
import { queryKeys } from './queries'
import { RUN_EVENT_BATCH_MS } from './run-events'
import type { ApiRun } from '@open-mercato/cezar-api-client'
import { installGlobalEventsHooks, runRecord, BOOT, slimRun, client, mount, json, deferredResponse } from './global-events-test-helpers'

installGlobalEventsHooks()

describe('useGlobalEvents — run events', () => {
  it('does not resurrect a run deleted while its unknown-run read was in flight', async () => {
    vi.useFakeTimers()
    client.setQueryData<ApiRun[]>(queryKeys.runs.list(), [runRecord('r0')])
    const deferred = deferredResponse()
    vi.mocked(fetch).mockReturnValueOnce(deferred.promise)
    const { source } = mount()

    source.emit('run', slimRun(runRecord('r1', { status: 'queued' })))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RUN_EVENT_BATCH_MS + 5)
    })
    source.emit('run-deleted', JSON.stringify({ id: 'r1', project: BOOT }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RUN_EVENT_BATCH_MS + 5)
    })

    await act(async () => deferred.resolve(json(runRecord('r1', { status: 'queued', task: 'fetched' }))))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })

    expect(client.getQueryData<ApiRun[]>(queryKeys.runs.list())?.map((row) => row.id)).toEqual(['r0'])
  })

  it('retries a transient unknown-run read and inserts the row once it answers', async () => {
    vi.useFakeTimers()
    client.setQueryData<ApiRun[]>(queryKeys.runs.list(), [runRecord('r0')])
    vi.mocked(fetch)
      .mockRejectedValueOnce(new Error('connection refused'))
      .mockResolvedValueOnce(json(runRecord('r1', { status: 'running', task: 'fetched' })))
    const { source } = mount()

    source.emit('run', slimRun(runRecord('r1', { status: 'running' })))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RUN_EVENT_BATCH_MS + 5)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000)
    })

    expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThanOrEqual(2)
    expect(client.getQueryData<ApiRun[]>(queryKeys.runs.list())?.find((row) => row.id === 'r1'))
      .toMatchObject({ status: 'running', task: 'fetched' })
  })

  it('pins an unknown-run retry to the project the frame arrived in', async () => {
    vi.useFakeTimers()
    setApiScope('project-a')
    const projectAKey = queryKeys.runs.list()
    client.setQueryData<ApiRun[]>(projectAKey, [runRecord('r0')])
    vi.mocked(fetch)
      .mockRejectedValueOnce(new Error('connection refused'))
      .mockResolvedValueOnce(json(runRecord('r1', { status: 'running', task: 'fetched' })))
    const { source } = mount()

    source.emit('run', slimRun(runRecord('r1', { status: 'running' }), 'project-a'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RUN_EVENT_BATCH_MS + 5)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    setApiScope('project-b')
    const projectBKey = queryKeys.runs.list()
    client.setQueryData<ApiRun[]>(projectBKey, [runRecord('b0')])
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000)
    })

    expect(String(vi.mocked(fetch).mock.calls.at(-1)?.[0])).toContain('/p/project-a/runs/r1')
    expect(client.getQueryData<ApiRun[]>(projectAKey)?.map((row) => row.id)).toEqual(['r0', 'r1'])
    expect(client.getQueryData<ApiRun[]>(projectBKey)?.map((row) => row.id)).toEqual(['b0'])
  })

  it('does not overwrite a row another path refreshed while the unknown run was hydrating', async () => {
    vi.useFakeTimers()
    const listKey = queryKeys.runs.list()
    client.setQueryData<ApiRun[]>(listKey, [runRecord('r0')])
    const deferred = deferredResponse()
    vi.mocked(fetch).mockReturnValueOnce(deferred.promise)
    const { source } = mount()

    source.emit('run', slimRun(runRecord('r1', { status: 'queued' })))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RUN_EVENT_BATCH_MS + 5)
    })
    client.setQueryData<ApiRun[]>(listKey, [runRecord('r0'), runRecord('r1', { status: 'done', task: 'fresh' })])

    await act(async () => deferred.resolve(json(runRecord('r1', { status: 'queued', task: 'stale' }))))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })

    expect(client.getQueryData<ApiRun[]>(listKey)?.find((row) => row.id === 'r1'))
      .toMatchObject({ status: 'done', task: 'fresh' })
  })

  it('folds a pending frame over a row another path inserted while the unknown run was hydrating', async () => {
    vi.useFakeTimers()
    const listKey = queryKeys.runs.list()
    client.setQueryData<ApiRun[]>(listKey, [runRecord('r0')])
    const deferred = deferredResponse()
    vi.mocked(fetch).mockReturnValueOnce(deferred.promise)
    const { source } = mount()

    source.emit('run', slimRun(runRecord('r1', { status: 'queued' })))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RUN_EVENT_BATCH_MS + 5)
    })
    source.emit('run', slimRun(runRecord('r1', { status: 'failed' })))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RUN_EVENT_BATCH_MS + 5)
    })
    client.setQueryData<ApiRun[]>(listKey, [runRecord('r0'), runRecord('r1', { status: 'queued', task: 'refetched' })])

    await act(async () => deferred.resolve(json(runRecord('r1', { status: 'queued', task: 'fetched', steps: [] }))))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })

    expect(client.getQueryData<ApiRun[]>(listKey)?.find((row) => row.id === 'r1'))
      .toMatchObject({ status: 'failed', task: 'refetched' })
  })

  it('refetches the captured project list once when unknown-run retries are exhausted', async () => {
    vi.useFakeTimers()
    setApiScope('project-a')
    const projectAKey = queryKeys.runs.list()
    client.setQueryData<ApiRun[]>(projectAKey, [runRecord('r0')])
    vi.mocked(fetch).mockRejectedValue(new Error('connection refused'))
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    const { source } = mount()

    source.emit('run', slimRun(runRecord('r1', { status: 'failed' }), 'project-a'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RUN_EVENT_BATCH_MS + 5)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000)
    })

    expect(invalidate).toHaveBeenCalledWith({ queryKey: projectAKey, refetchType: 'active' })
  })
})
