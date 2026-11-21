import { lifecycleQueryKeys } from './worktree-lifecycle'
import { QueryClientProvider, QueryObserver } from '@tanstack/react-query'
import { act, render, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { GlobalEventsProvider, useGlobalEvents, useRunUsage, useUsage } from './global-events'
import { queryKeys, workspaceQueryKeys } from './queries'
import { installGlobalEventsHooks, FakeEventSource, SAMPLE, BOOT, client, usage, mount, setVisibility, json } from './global-events-test-helpers'

installGlobalEventsHooks()

describe('GlobalEventsProvider', () => {
  it('mounts one stream for the whole tree and publishes usage to it', () => {
    function Probe() {
      const all = useUsage()
      const one = useRunUsage('r1')
      return <output data-testid="probe">{`${Object.keys(all).join(',')}|${one?.cpuPct ?? '-'}`}</output>
    }

    const view = render(
      <QueryClientProvider client={client}>
        <GlobalEventsProvider>
          <Probe />
          <Probe />
        </GlobalEventsProvider>
      </QueryClientProvider>,
    )

    expect(FakeEventSource.instances).toHaveLength(1)
    expect(view.getAllByTestId('probe')[0]?.textContent).toBe('|-')

    FakeEventSource.last.emit('usage', JSON.stringify({ project: BOOT, usage: { r1: SAMPLE } }))

    for (const probe of view.getAllByTestId('probe')) {
      expect(probe.textContent).toBe('r1|12')
    }
  })

  it('renders outside a provider as an idle cockpit, not a crash', () => {
    function Probe() {
      return <output data-testid="probe">{`${Object.keys(useUsage()).length}${useRunUsage('r1') ? '!' : ''}`}</output>
    }
    const view = render(<Probe />)
    expect(view.getByTestId('probe').textContent).toBe('0')
  })
})


it.each(['event', 'reconnect', 'visibility'])('discards old project/tracker requests after %s', async trigger => {
  const keys = [workspaceQueryKeys.projects, ['tracker', BOOT, 'association']] as const
  const controls = keys.map((queryKey) => {
    let resolveOld!: (value: string) => void
    const old = new Promise<string>((resolve) => { resolveOld = resolve })
    const read = vi.fn().mockReturnValueOnce(old).mockResolvedValue('new')
    const observer = new QueryObserver(client, { queryKey, queryFn: read })
    const unsubscribe = observer.subscribe(() => {})
    return { queryKey, read, resolveOld, unsubscribe }
  })
  try {
    const { source } = mount()
    if (trigger === 'event') source.emit('tracker-changed', JSON.stringify({ project: BOOT }))
    else if (trigger === 'reconnect') { source.open(); source.drop(); source.open() }
    else { setVisibility('hidden'); setVisibility('visible') }
    await waitFor(() => controls.forEach(({ read }) => expect(read).toHaveBeenCalledTimes(2)))
    await act(async () => controls.forEach(({ resolveOld }) => resolveOld('old')))
    controls.forEach(({ queryKey }) => expect(client.getQueryData(queryKey)).toBe('new'))
  } finally { controls.forEach(({ unsubscribe }) => unsubscribe()) }
})


describe('worktree lifecycle SSE invalidations', () => {
  const identity = '11111111-1111-4111-8111-111111111111'
  it('validates payloads, marks only the matching project stale, and never seeds output', async () => {
    vi.useFakeTimers()
    const activeKey = lifecycleQueryKeys.operation(identity)
    const otherKey = lifecycleQueryKeys.operation(identity, 'other-project')
    client.setQueryData(activeKey, {operation:'active'})
    client.setQueryData(otherKey, {operation:'other'})
    const {source} = mount()
    source.emit('worktree-lifecycle', JSON.stringify({projectId:BOOT,worktreeId:'invalid',revision:1}))
    await act(async () => { await vi.advanceTimersByTimeAsync(110) })
    expect(client.getQueryState(activeKey)?.isInvalidated).toBe(false)
    source.emit('worktree-lifecycle', JSON.stringify({projectId:'other-project',worktreeId:identity,operationId:identity,revision:1}))
    await act(async () => { await vi.advanceTimersByTimeAsync(110) })
    expect(client.getQueryState(activeKey)?.isInvalidated).toBe(false)
    expect(client.getQueryState(otherKey)?.isInvalidated).toBe(true)
    source.emit('worktree-lifecycle', JSON.stringify({projectId:BOOT,worktreeId:identity,operationId:identity,revision:2}))
    await act(async () => { await vi.advanceTimersByTimeAsync(110) })
    expect(client.getQueryState(activeKey)?.isInvalidated).toBe(true)
    expect(client.getQueryData(lifecycleQueryKeys.output(identity))).toBeUndefined()
  })
  it('cancels staged output refresh when the global stream unmounts', async () => {
    vi.useFakeTimers()
    const key = lifecycleQueryKeys.operation(identity)
    client.setQueryData(key, {operation:'active'})
    const {source,unmount} = mount()
    source.emit('worktree-lifecycle', JSON.stringify({projectId:BOOT,worktreeId:identity,revision:2}))
    unmount()
    await act(async () => { await vi.advanceTimersByTimeAsync(1100) })
    expect(client.getQueryState(key)?.isInvalidated).toBe(false)
  })
})

describe('useGlobalEvents — artifacts', () => {
  const artifact = (name: string, updatedAt = '2026-10-22T10:00:00.000Z') => ({
    name,
    kind: 'html' as const,
    title: name,
    size: 10,
    updatedAt,
  })
  const frame = (runId: string, names: string[], project: string | undefined = BOOT) =>
    JSON.stringify({ type: 'artifacts', runId, artifacts: names.map((name) => artifact(name)), truncated: false, project })

  it('replaces the cached listing for that run — never merges', () => {
    client.setQueryData(queryKeys.runs.artifacts('r1'), { artifacts: [artifact('old.html')], truncated: true })
    const { source } = mount()

    source.emit('artifacts', frame('r1', ['demo.html', 'notes.md']))

    expect(client.getQueryData(queryKeys.runs.artifacts('r1'))).toEqual({
      artifacts: [artifact('demo.html'), artifact('notes.md')],
      truncated: false,
    })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('keeps the kept versions, and patches an impact control showing that run', () => {
    client.setQueryData(queryKeys.runs.artifacts('r1'), { artifacts: [], truncated: false })
    const subject = {
      run: { id: 'r1', status: 'running', title: 't', createdAt: '2026-10-22T10:00:00.000Z' },
      subject: { kind: 'pr', number: 12, headSha: 'abc' },
      artifacts: [],
      truncated: false,
      stale: false,
    }
    const other = { ...subject, run: { ...subject.run, id: 'r2' } }
    client.setQueryData(queryKeys.runs.impactSubject('pr:12'), subject)
    client.setQueryData(queryKeys.runs.impactSubject('pr:13'), other)
    const { source } = mount()
    const versions = [{ version: 1, updatedAt: '2026-10-22T10:00:00.000Z', files: ['impact.html'] }]
    source.emit(
      'artifacts',
      JSON.stringify({ type: 'artifacts', runId: 'r1', artifacts: [artifact('impact.html')], truncated: false, versions, project: BOOT }),
    )

    expect(client.getQueryData(queryKeys.runs.artifacts('r1'))).toEqual({ artifacts: [artifact('impact.html')], truncated: false, versions })
    expect(client.getQueryData(queryKeys.runs.impactSubject('pr:12'))).toEqual({ ...subject, artifacts: [artifact('impact.html')], versions })
    expect(client.getQueryData(queryKeys.runs.impactSubject('pr:13'))).toEqual(other)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('creates no cache for a run nobody opened, and ignores another project', () => {
    client.setQueryData(queryKeys.runs.artifacts('r1'), { artifacts: [], truncated: false })
    const { source } = mount()

    source.emit('artifacts', frame('r2', ['demo.html']))
    source.emit('artifacts', frame('r1', ['demo.html'], 'some-other-project'))
    source.emit('artifacts', '{not json')

    expect(client.getQueryData(queryKeys.runs.artifacts('r2'))).toBeUndefined()
    expect(client.getQueryData(queryKeys.runs.artifacts('r1'))).toEqual({ artifacts: [], truncated: false })
  })

  it('marks the project Assets page stale for its own project only (Phase 3)', () => {
    client.setQueryData(queryKeys.runs.projectAssets, { assets: [], truncated: false })
    const { source } = mount()
    const state = () => client.getQueryState(queryKeys.runs.projectAssets)

    source.emit('artifacts', frame('r1', ['demo.html'], 'some-other-project'))
    expect(state()?.isInvalidated).toBe(false)

    source.emit('artifacts', frame('r1', ['demo.html']))
    expect(state()?.isInvalidated).toBe(true)
  })
})
