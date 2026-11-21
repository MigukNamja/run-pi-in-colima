import { MemoryRouter } from 'react-router'
import { TaskRow } from '@/routes/dashboard/rows'
import { dashboardTruthRevision, reconcileDashboardTruth } from './dashboard-truth'
import { dashboardLive } from './dashboard-live'
import { act, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useGlobalEvents } from './global-events'
import { queryKeys, workspaceQueryKeys } from './queries'
import type { ApiRun } from '@open-mercato/cezar-api-client'
import { installGlobalEventsHooks, runRecord, SAMPLE, BOOT, stampedRun, flushRunEvents, client, usage, mount, json } from './global-events-test-helpers'

installGlobalEventsHooks()

describe('useGlobalEvents — run events', () => {
  it('invalidates the changes cache on a run event so an ended run’s final writes appear (#488)', async () => {
    client.setQueryData(queryKeys.runs.changes('r1'), { files: [], stat: { adds: 0, dels: 0, files: 0 } })
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    const { source } = mount()

    source.emit('run', stampedRun(runRecord('r1', { status: 'done' })))
    await flushRunEvents()

    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.runs.changes('r1') })
  })

  it('does not invalidate a changes cache nobody opened — no background diff fetch', () => {
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    const { source } = mount()

    source.emit('run', stampedRun(runRecord('r2', { status: 'done' })))

    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: queryKeys.runs.changes('r2') })
  })

  it('refreshes the cross-project index from ANOTHER project\u2019s run event', async () => {
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    const { source } = mount()

    source.emit('run', stampedRun(runRecord('r9', { status: 'done' }), 'some-other-project'))

    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: workspaceQueryKeys.runsIndex })
    await vi.waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith({ queryKey: workspaceQueryKeys.runsIndex }),
    )
  })

  it('still refuses to write another project\u2019s run into THIS scope\u2019s list', async () => {
    client.setQueryData<ApiRun[]>(queryKeys.runs.list(), [])
    const { source } = mount()

    source.emit('run', stampedRun(runRecord('r9', { status: 'done' }), 'some-other-project'))

    expect(client.getQueryData<ApiRun[]>(queryKeys.runs.list())).toEqual([])
  })

  it('coalesces a burst of run events into ONE index refresh', async () => {
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    const { source } = mount()

    for (const status of ['queued', 'running', 'done'] as const) {
      source.emit('run', stampedRun(runRecord('r1', { status })))
    }

    await vi.waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith({ queryKey: workspaceQueryKeys.runsIndex }),
    )
    const indexRefreshes = invalidate.mock.calls.filter(
      (call) => (call[0] as { queryKey: unknown[] }).queryKey?.[1] === 'runs-index',
    )
    expect(indexRefreshes).toHaveLength(1)
  })

  it('invalidates dashboard summaries across scopes but never on usage frames', async () => {
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    const { source } = mount()
    source.emit('usage', JSON.stringify({ project: 'other', usage: {}, sentAt: '2026-09-18T00:00:00.000Z', samples: [] }))
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(invalidate.mock.calls.some(([options]) => options?.queryKey?.[1] === 'dashboard')).toBe(false)
    source.emit('run', stampedRun(runRecord('r9', { status: 'done' }), 'other'))
    await vi.waitFor(() => expect(invalidate.mock.calls.some(([options]) => options?.queryKey?.[1] === 'dashboard')).toBe(true))
    const options = invalidate.mock.calls.find(([options]) => options?.queryKey?.[1] === 'dashboard')![0]!
    expect(options.predicate!({ queryKey: ['workspace', 'dashboard', 'feed', 'github'] } as never)).toBe(false)
    expect(options.predicate!({ queryKey: ['workspace', 'dashboard', 'automations'] } as never)).toBe(false)
  })

  it('disables retained task links only for a removed project and restores a re-added project', () => {
    const { source } = mount()
    const row = { ...runRecord('retained'), projectId: 'removed-feed-project', lastActivityAt: '2026-01-01T00:00:00.000Z' }
    render(<MemoryRouter><TaskRow row={row} /><TaskRow row={{ ...row, projectId: 'still-present', title: 'Other project' }} /></MemoryRouter>)
    const link = screen.getByRole('link', { name: 'retained' })
    expect(link.getAttribute('aria-disabled')).toBeNull()
    const beforeRemoval = dashboardTruthRevision()
    source.emit('project-removed', JSON.stringify({ id: row.projectId }))
    expect(link.getAttribute('aria-disabled')).toBe('true')
    expect(link.getAttribute('tabindex')).toBe('-1')
    expect(screen.getByRole('link', { name: 'Other project' }).getAttribute('aria-disabled')).toBeNull()
    act(() => reconcileDashboardTruth(beforeRemoval, [row]))
    expect(link.getAttribute('aria-disabled')).toBe('true')
    act(() => reconcileDashboardTruth(dashboardTruthRevision(), []))
    expect(link.getAttribute('aria-disabled')).toBe('true')
    expect(screen.getByRole('link', { name: 'Other project' }).getAttribute('aria-disabled')).toBeNull()
    source.emit('project-added', JSON.stringify({ project: { id: row.projectId } }))
    expect(link.getAttribute('aria-disabled')).toBeNull()
    source.emit('project-removed', JSON.stringify({ id: row.projectId }))
    expect(link.getAttribute('aria-disabled')).toBe('true')
    act(() => reconcileDashboardTruth(dashboardTruthRevision(), [row]))
    expect(link.getAttribute('aria-disabled')).toBeNull()
  })

  it('keeps cross-project sample freshness and clears removed projects', () => {
    const { source } = mount()
    const sampledAt = '2026-09-18T00:00:00.000Z'
    source.emit('usage', JSON.stringify({ project: 'other', usage: { r9: SAMPLE }, samples: [{ projectId: 'other', runId: 'r9', sampledAt, ...SAMPLE }], sentAt: sampledAt }))
    expect(dashboardLive.getSnapshot().samples.some(s => s.projectId === 'other')).toBe(true)
    expect(usage.get()).toEqual({})
    source.emit('project-removed', JSON.stringify({ id: 'other' }))
    expect(dashboardLive.getSnapshot().samples.some(s => s.projectId === 'other')).toBe(false)
  })

  it('ignores a malformed frame and keeps serving the next one', async () => {
    client.setQueryData<ApiRun[]>(queryKeys.runs.list(), [])
    const { source } = mount()

    source.emit('run', 'not json{')
    source.emit('run', '{"no":"id"}')
    expect(client.getQueryData<ApiRun[]>(queryKeys.runs.list())).toEqual([])

    source.emit('run', stampedRun(runRecord('r1')))
    await flushRunEvents()
    expect(client.getQueryData<ApiRun[]>(queryKeys.runs.list())).toHaveLength(1)
  })

  it('drops a deleted run from the list and throws away its detail and diff caches', async () => {
    client.setQueryData<ApiRun[]>(queryKeys.runs.list(), [runRecord('r1'), runRecord('r2')])
    client.setQueryData(queryKeys.runs.detail('r1'), runRecord('r1'))
    client.setQueryData(queryKeys.runs.diff('r1'), { files: [] })
    const { source } = mount()

    source.emit('run-deleted', JSON.stringify({ id: 'r1', project: BOOT }))
    await flushRunEvents()

    expect(client.getQueryData<ApiRun[]>(queryKeys.runs.list())?.map((r) => r.id)).toEqual(['r2'])
    expect(client.getQueryData(queryKeys.runs.detail('r1'))).toBeUndefined()
    expect(client.getQueryData(queryKeys.runs.diff('r1'))).toBeUndefined()
    expect(client.getQueryData(queryKeys.runs.detail('r2'))).toBeUndefined()
  })
})
