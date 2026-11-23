import { QueryClientProvider } from '@tanstack/react-query'
import { act, render, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { GlobalEventsProvider, useGlobalEvents } from './global-events'
import { setApiScope } from '@open-mercato/cezar-api-client'
import { queryKeys, useRuns, useTodos, workspaceQueryKeys } from './queries'
import { RUN_EVENT_BATCH_MS } from './run-events'
import type { ApiRun } from '@open-mercato/cezar-api-client'
import { installGlobalEventsHooks, FakeEventSource, runRecord, BOOT, stampedRun, client, mount, json, deferredResponse, invalidatedKeys } from './global-events-test-helpers'

installGlobalEventsHooks()

describe('useGlobalEvents — reconcile doctrine', () => {
  /** The keys a reconcile must reach. */
  function invalidatedKeys(spy: { mock: { calls: unknown[][] } }): unknown[] {
    return spy.mock.calls.map((call) => (call[0] as { queryKey: unknown }).queryKey)
  }

  it('does not reconcile on the first open — the queries are already fetching', () => {
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    const { source } = mount()

    source.open()

    expect(invalidate).not.toHaveBeenCalled()
  })

  it('refetches the authoritative endpoints on reconnect', async () => {
    client.setQueryData(managerKeys.approvals('global'), [])
    const { source } = mount()
    source.open()
    const invalidate = vi.spyOn(client, 'invalidateQueries')

    await act(async () => { source.drop(); source.open() })

    expect(invalidatedKeys(invalidate)).toEqual(expect.arrayContaining([
      queryKeys.runs.all,
      workspaceQueryKeys.runsIndex,
      queryKeys.todos,
      queryKeys.health,
      queryKeys.worktrees,
      workspaceQueryKeys.providerStatus,
      workspaceQueryKeys.skillsUpdateAll,
      managerKeys.list,
      managerKeys.approvals('global'),
      ['run-history', 'default'],
      ['run-history-context', 'default'],
    ]))
  })

  it('marks cached inactive project and transcript queries stale on reconnect', async () => {
    setApiScope('project-b')
    const projectAListKey = ['project-a', 'runs', 'list'] as const
    const projectAHistoryKey = ['run-history', 'project-a', 'run-1'] as const
    client.setQueryData(projectAListKey, [])
    client.setQueryData(projectAHistoryKey, { pages: [], pageParams: [] })
    const { source } = mount()
    source.open()
    source.drop()
    source.open()

    await waitFor(() => {
      expect(client.getQueryState(projectAListKey)?.isInvalidated).toBe(true)
      expect(client.getQueryState(projectAHistoryKey)?.isInvalidated).toBe(true)
    })
  })

  it('flushes the queued run batch before reconnect reconciliation', async () => {
    const initial = deferredResponse()
    const reconciled = deferredResponse()
    vi.mocked(fetch).mockReturnValueOnce(initial.promise).mockReturnValueOnce(reconciled.promise)

    function RunsProbe() {
      useRuns()
      return null
    }

    render(
      <QueryClientProvider client={client}>
        <GlobalEventsProvider>
          <RunsProbe />
        </GlobalEventsProvider>
      </QueryClientProvider>,
    )
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    const source = FakeEventSource.last
    source.open()
    await act(async () => initial.resolve(json([runRecord('r1', { status: 'queued' })])))
    await waitFor(() => expect(client.getQueryData<ApiRun[]>(queryKeys.runs.list())?.[0]?.status).toBe('queued'))

    source.emit('run', stampedRun(runRecord('r1', { status: 'running' })))
    source.drop()
    source.open()
    expect(client.getQueryData<ApiRun[]>(queryKeys.runs.list())?.[0]?.status).toBe('running')
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))

    source.emit('run', stampedRun(runRecord('r1', { status: 'done' })))
    await act(async () => reconciled.resolve(json([runRecord('r1', { status: 'running' })])))
    await waitFor(() => expect(client.getQueryData<ApiRun[]>(queryKeys.runs.list())?.[0]?.status).toBe('done'))
    await new Promise((resolve) => setTimeout(resolve, RUN_EVENT_BATCH_MS + 10))
    expect(client.getQueryData<ApiRun[]>(queryKeys.runs.list())?.[0]?.status).toBe('done')
  })

  it('does not apply a queued todo snapshot over the authoritative reconcile response', async () => {
    const initial = deferredResponse()
    const reconciled = deferredResponse()
    const afterEvent = deferredResponse()
    vi.mocked(fetch)
      .mockReturnValueOnce(initial.promise)
      .mockReturnValueOnce(reconciled.promise)
      .mockReturnValueOnce(afterEvent.promise)

    function TodosProbe() {
      useTodos()
      return null
    }

    render(
      <QueryClientProvider client={client}>
        <GlobalEventsProvider>
          <TodosProbe />
        </GlobalEventsProvider>
      </QueryClientProvider>,
    )
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    const source = FakeEventSource.last
    source.open()
    await act(async () => initial.resolve(json([{ id: 'todo-b', summary: 'authoritative' }])) )
    await waitFor(() => expect(client.getQueryData(queryKeys.todos)).toEqual([
      { id: 'todo-b', summary: 'authoritative' },
    ]))

    source.drop()
    source.open()
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
    source.emit('todos', JSON.stringify({
      project: BOOT,
      items: [{ id: 'todo-a', summary: 'stale stream snapshot' }],
    }))
    await act(async () => reconciled.resolve(json([{ id: 'todo-b', summary: 'authoritative' }])) )
    await waitFor(() => expect(client.getQueryData(queryKeys.todos)).toEqual([
      { id: 'todo-b', summary: 'authoritative' },
    ]))
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3))
    await act(async () => afterEvent.resolve(json([{ id: 'todo-b', summary: 'authoritative' }])) )
    await waitFor(() => expect(client.getQueryData(queryKeys.todos)).toEqual([
      { id: 'todo-b', summary: 'authoritative' },
    ]))
  })
})
