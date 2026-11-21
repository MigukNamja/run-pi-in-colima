import { describe, expect, it, vi } from 'vitest'
import { useGlobalEvents } from './global-events'
import { queryKeys, workspaceQueryKeys } from './queries'
import type { ApiRun, ProviderStatusResponse } from '@open-mercato/cezar-api-client'
import { installGlobalEventsHooks, runRecord, SAMPLE, BOOT, CONNECTED_PROVIDERS, client, usage, mount, json } from './global-events-test-helpers'

installGlobalEventsHooks()

describe('useGlobalEvents — todos', () => {
  it('replaces the inbox cache, seeding it even when nothing fetched it', () => {
    const { source } = mount()

    source.emit('todos', JSON.stringify({ project: BOOT, items: [{ id: 't1', summary: 'Review the PR' }] }))
    expect(client.getQueryData(queryKeys.todos)).toEqual([{ id: 't1', summary: 'Review the PR' }])

    source.emit('todos', JSON.stringify({ project: BOOT, items: [] }))
    expect(client.getQueryData(queryKeys.todos)).toEqual([])
  })
})

describe('useGlobalEvents — usage', () => {
  it('feeds the usage store and never touches the runs cache', () => {
    const list: ApiRun[] = [runRecord('r1')]
    client.setQueryData<ApiRun[]>(queryKeys.runs.list(), list)
    client.setQueryData(queryKeys.runs.detail('r1'), runRecord('r1'))
    const { source } = mount()

    source.emit('usage', JSON.stringify({ project: BOOT, usage: { r1: SAMPLE } }))

    expect(usage.get()).toEqual({ r1: SAMPLE })
    expect(client.getQueryData<ApiRun[]>(queryKeys.runs.list())).toBe(list)
    expect(client.getQueryData<ApiRun>(queryKeys.runs.detail('r1'))?.usage).toBeUndefined()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('ignores ping — it is a keep-alive, not news', () => {
    client.setQueryData<ApiRun[]>(queryKeys.runs.list(), [])
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    const { source } = mount()

    source.emit('ping', '')

    expect(invalidate).not.toHaveBeenCalled()
    expect(client.getQueryData<ApiRun[]>(queryKeys.runs.list())).toEqual([])
    expect(usage.get()).toEqual({})
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe('useGlobalEvents — provider status', () => {
  it('patches the provider cache immediately from a workspace provider-status event', () => {
    client.setQueryData(workspaceQueryKeys.providerStatus, CONNECTED_PROVIDERS)
    const { source } = mount()

    source.emit('provider-status', JSON.stringify({
      provider: 'claude',
      status: 'disconnected',
      enabled: true,
      hint: 'Authentication was rejected during a run. Reconnect, then try again.',
    }))

    expect(client.getQueryData<ProviderStatusResponse>(
      workspaceQueryKeys.providerStatus,
    )?.providers[0]).toEqual({
      provider: 'claude',
      status: 'disconnected',
      enabled: true,
      hint: 'Authentication was rejected during a run. Reconnect, then try again.',
    })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('ignores malformed frames without poisoning the next provider-status event', () => {
    client.setQueryData(workspaceQueryKeys.providerStatus, CONNECTED_PROVIDERS)
    const { source } = mount()

    source.emit('provider-status', 'not json{')
    expect(client.getQueryData(workspaceQueryKeys.providerStatus)).toBe(CONNECTED_PROVIDERS)

    source.emit('provider-status', JSON.stringify({
      provider: 'future',
      status: 'disconnected',
    }))
    expect(client.getQueryData(workspaceQueryKeys.providerStatus)).toBe(CONNECTED_PROVIDERS)

    source.emit('provider-status', JSON.stringify({
      provider: 'codex',
      status: 'disconnected',
      enabled: false,
    }))
    expect(client.getQueryData<ProviderStatusResponse>(
      workspaceQueryKeys.providerStatus,
    )?.providers[1]).toEqual({
      provider: 'codex',
      status: 'disconnected',
      enabled: false,
    })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('does not invent an unfetched provider cache', () => {
    const { source } = mount()

    source.emit('provider-status', JSON.stringify({
      provider: 'claude',
      status: 'disconnected',
    }))

    expect(client.getQueryData(workspaceQueryKeys.providerStatus)).toBeUndefined()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('ignores malformed and unknown unfetched provider events without starting a query', () => {
    const { source } = mount()

    source.emit('provider-status', 'not json{')
    source.emit('provider-status', JSON.stringify({ provider: 'future', status: 'disconnected' }))

    expect(client.getQueryData(workspaceQueryKeys.providerStatus)).toBeUndefined()
    expect(fetch).not.toHaveBeenCalled()
  })
})
