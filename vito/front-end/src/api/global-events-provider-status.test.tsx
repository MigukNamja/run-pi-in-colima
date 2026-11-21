import { QueryClientProvider } from '@tanstack/react-query'
import { act, render, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { GlobalEventsProvider, useGlobalEvents } from './global-events'
import { setApiScope } from '@open-mercato/cezar-api-client'
import { useProviderStatus, workspaceQueryKeys } from './queries'
import type { ProviderStatusResponse } from '@open-mercato/cezar-api-client'
import { installGlobalEventsHooks, FakeEventSource, CONNECTED_PROVIDERS, client, mount, json, deferredResponse } from './global-events-test-helpers'

installGlobalEventsHooks()

describe('useGlobalEvents — provider status', () => {
  it('cancels a stale initial provider request and refetches after an SSE incident', async () => {
    const initial = deferredResponse()
    const replacement = deferredResponse()
    const staleConnected = {
      providers: [
        { provider: 'claude', status: 'connected', enabled: true },
        { provider: 'codex', status: 'connected', enabled: true },
        { provider: 'opencode', status: 'connected', enabled: true },
      { provider: 'cursor', status: 'not-installed', enabled: true },
      ],
    }
    const latched = {
      providers: [
        {
          provider: 'claude',
          status: 'disconnected',
          enabled: true,
          authFailureId: 'incident-1',
          hint: 'Reconnect, then try again.',
        },
        { provider: 'codex', status: 'connected', enabled: true },
        { provider: 'opencode', status: 'connected', enabled: true },
      { provider: 'cursor', status: 'not-installed', enabled: true },
      ],
    }
    vi.mocked(fetch).mockReturnValueOnce(initial.promise).mockReturnValueOnce(replacement.promise)

    function ProviderProbe() {
      const status = useProviderStatus()
      return <output data-testid="provider-status">{status.data?.providers[0]?.status ?? 'pending'}</output>
    }

    render(
      <QueryClientProvider client={client}>
        <GlobalEventsProvider>
          <ProviderProbe />
        </GlobalEventsProvider>
      </QueryClientProvider>,
    )
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))

    FakeEventSource.last.emit('provider-status', JSON.stringify({
      provider: 'claude',
      status: 'disconnected',
      authFailureId: 'incident-1',
      hint: 'Reconnect, then try again.',
    }))
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))

    await act(async () => initial.resolve(json(staleConnected)))
    expect(client.getQueryData(workspaceQueryKeys.providerStatus)).toBeUndefined()
    expect(document.querySelector('[data-testid="provider-status"]')?.textContent).not.toBe('connected')

    await act(async () => replacement.resolve(json(latched)))
    await waitFor(() => expect(client.getQueryData<ProviderStatusResponse>(
      workspaceQueryKeys.providerStatus,
    )?.providers[0]).toMatchObject({ status: 'disconnected', authFailureId: 'incident-1' }))
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('coalesces a second uncached provider event into one trailing refetch', async () => {
    const initial = deferredResponse()
    const replacement = deferredResponse()
    const final = deferredResponse()
    const staleConnected = {
      providers: [
        { provider: 'claude', status: 'connected', enabled: true },
        { provider: 'codex', status: 'connected', enabled: true },
        { provider: 'opencode', status: 'connected', enabled: true },
      { provider: 'cursor', status: 'not-installed', enabled: true },
      ],
    }
    const onlyClaudeIncident = {
      providers: [
        { provider: 'claude', status: 'disconnected', enabled: true, authFailureId: 'incident-a' },
        { provider: 'codex', status: 'connected', enabled: true },
        { provider: 'opencode', status: 'connected', enabled: true },
      { provider: 'cursor', status: 'not-installed', enabled: true },
      ],
    }
    const bothIncidents = {
      providers: [
        { provider: 'claude', status: 'disconnected', enabled: true, authFailureId: 'incident-a' },
        { provider: 'codex', status: 'disconnected', enabled: true, authFailureId: 'incident-b' },
        { provider: 'opencode', status: 'connected', enabled: true },
      { provider: 'cursor', status: 'not-installed', enabled: true },
      ],
    }
    vi.mocked(fetch)
      .mockReturnValueOnce(initial.promise)
      .mockReturnValueOnce(replacement.promise)
      .mockReturnValueOnce(final.promise)

    function ProviderProbe() {
      useProviderStatus()
      return null
    }

    render(
      <QueryClientProvider client={client}>
        <GlobalEventsProvider>
          <ProviderProbe />
        </GlobalEventsProvider>
      </QueryClientProvider>,
    )
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))

    FakeEventSource.last.emit('provider-status', JSON.stringify({
      provider: 'claude', status: 'disconnected', authFailureId: 'incident-a',
    }))
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
    FakeEventSource.last.emit('provider-status', JSON.stringify({
      provider: 'codex', status: 'disconnected', authFailureId: 'incident-b',
    }))
    expect(fetch).toHaveBeenCalledTimes(2)

    await act(async () => initial.resolve(json(staleConnected)))
    expect(fetch).toHaveBeenCalledTimes(2)
    await act(async () => replacement.resolve(json(onlyClaudeIncident)))
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3))
    await act(async () => final.resolve(json(bothIncidents)))

    await waitFor(() => expect(client.getQueryData<ProviderStatusResponse>(
      workspaceQueryKeys.providerStatus,
    )).toEqual(bothIncidents))
    await act(async () => {})
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it('applies provider status while a different project scope is active', () => {
    setApiScope('other-project')
    client.setQueryData(workspaceQueryKeys.providerStatus, CONNECTED_PROVIDERS)
    const { source } = mount()

    source.emit('provider-status', JSON.stringify({
      provider: 'opencode',
      status: 'disconnected',
      enabled: true,
    }))

    expect(client.getQueryData<ProviderStatusResponse>(
      workspaceQueryKeys.providerStatus,
    )?.providers[2]).toEqual({
      provider: 'opencode',
      status: 'disconnected',
      enabled: true,
    })
  })
})
