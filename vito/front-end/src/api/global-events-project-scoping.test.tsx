import { act } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useGlobalEvents } from './global-events'
import { setApiScope } from '@open-mercato/cezar-api-client'
import { queryKeys } from './queries'
import { RUN_EVENT_BATCH_MS } from './run-events'
import type { ApiRun } from '@open-mercato/cezar-api-client'
import { installGlobalEventsHooks, runRecord, SAMPLE, BOOT, stampedRun, flushRunEvents, client, usage, mount } from './global-events-test-helpers'

installGlobalEventsHooks()

describe('useGlobalEvents — project scoping (multi-project spec, step 3.1)', () => {
  it('drops another project\'s stamped events when unscoped — no cross-project cache bleed', () => {
    client.setQueryData<ApiRun[]>(queryKeys.runs.list(), [])
    const { source } = mount()

    source.emit('run', stampedRun(runRecord('theirs'), 'other-project'))
    source.emit('todos', JSON.stringify({ project: 'other-project', items: [{ id: 't9' }] }))
    source.emit('usage', JSON.stringify({ project: 'other-project', usage: { theirs: SAMPLE } }))

    expect(client.getQueryData<ApiRun[]>(queryKeys.runs.list())).toEqual([])
    expect(client.getQueryData(queryKeys.todos)).toBeUndefined()
    expect(usage.get()).toEqual({})
  })

  it('drops an unstamped frame — without an owner it belongs to no one', () => {
    client.setQueryData<ApiRun[]>(queryKeys.runs.list(), [])
    const { source } = mount()

    source.emit('run', JSON.stringify(runRecord('r1')))

    expect(client.getQueryData<ApiRun[]>(queryKeys.runs.list())).toEqual([])
  })

  it('drops stamped events until health has named the boot project, without crashing', async () => {
    client.removeQueries({ queryKey: queryKeys.health })
    client.setQueryData<ApiRun[]>(queryKeys.runs.list(), [])
    const { source } = mount()

    source.emit('run', stampedRun(runRecord('r1')))
    expect(client.getQueryData<ApiRun[]>(queryKeys.runs.list())).toEqual([])

    client.setQueryData(queryKeys.health, { bootProject: BOOT })
    source.emit('run', stampedRun(runRecord('r1')))
    await flushRunEvents()
    expect(client.getQueryData<ApiRun[]>(queryKeys.runs.list())).toHaveLength(1)
  })

  it('applies the scoped project\'s events — and only those — once a scope is mounted', async () => {
    setApiScope('other-project')
    client.setQueryData<ApiRun[]>(queryKeys.runs.list(), [])
    const { source } = mount()

    source.emit('run', stampedRun(runRecord('boot-run'), BOOT))
    expect(client.getQueryData<ApiRun[]>(queryKeys.runs.list())).toEqual([])

    source.emit('run', stampedRun(runRecord('theirs'), 'other-project'))
    source.emit('usage', JSON.stringify({ project: 'other-project', usage: { theirs: SAMPLE } }))
    await flushRunEvents()

    expect(client.getQueryData<ApiRun[]>(queryKeys.runs.list())?.map((r) => r.id)).toEqual(['theirs'])
    expect(usage.get()).toEqual({ theirs: SAMPLE })
  })

  it('drops a queued event when the active project changes before the batch flushes', async () => {
    vi.useFakeTimers()
    setApiScope('project-a')
    const projectAKey = queryKeys.runs.list()
    client.setQueryData<ApiRun[]>(projectAKey, [])
    const { source } = mount()
    const invalidate = vi.spyOn(client, 'invalidateQueries')

    source.emit('run', stampedRun(runRecord('r1'), 'project-a'))
    setApiScope('project-b')
    const projectBKey = queryKeys.runs.list()
    client.setQueryData<ApiRun[]>(projectBKey, [])

    await act(async () => {
      await vi.advanceTimersByTimeAsync(RUN_EVENT_BATCH_MS)
    })

    await act(async () => {
      await vi.advanceTimersByTimeAsync(450)
    })

    expect(client.getQueryData<ApiRun[]>(projectAKey)).toEqual([])
    expect(client.getQueryData<ApiRun[]>(projectBKey)).toEqual([])
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ['project-a', 'runs'],
      refetchType: 'none',
    })
  })

  it('marks an inactive project cache stale without applying its event to the active scope', async () => {
    setApiScope('project-b')
    const projectAKey = ['project-a', 'runs', 'list'] as const
    client.setQueryData<ApiRun[]>(projectAKey, [runRecord('r1')])
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    const { source } = mount()

    source.emit('run', stampedRun(runRecord('r1', { status: 'done' }), 'project-a'))
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 450))
    })

    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['project-a', 'runs'], refetchType: 'none' })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['project-a', 'todos'], refetchType: 'none' })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['project-a', 'worktrees'], refetchType: 'none' })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['run-history', 'project-a'], refetchType: 'none' })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['run-history-context', 'project-a'], refetchType: 'none' })
    expect(client.getQueryData<ApiRun[]>(projectAKey)?.[0]?.status).toBe('running')
    expect(client.getQueryData<ApiRun[]>(queryKeys.runs.list())).toBeUndefined()
  })

  it('refetches an inactive cache if that project becomes active before the debounce flushes', async () => {
    vi.useFakeTimers()
    setApiScope('project-b')
    client.setQueryData<ApiRun[]>(['project-a', 'runs', 'list'], [runRecord('r1')])
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    const { source } = mount()

    source.emit('run', stampedRun(runRecord('r1', { status: 'done' }), 'project-a'))
    setApiScope('project-a')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(450)
    })

    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ['project-a', 'runs'],
      refetchType: 'active',
    })
  })
})
