import { act, screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { workspaceQueryKeys } from '@/api/queries'
import type {
  ConfigResponse,
  ProviderStatusResponse,
} from '@open-mercato/cezar-api-client'
import { PROVIDERS_CONNECTED, MODELS_JSON_HINT, PROVIDERS_REFUSED, CONFIG } from './new-task-test-fixtures'
import { installNewTaskHooks, requests, deferredJson, serve, renderNewTask, textarea, location } from './new-task-test-helpers'

installNewTaskHooks()

describe('bookmarklet auto-start', () => {
  const runsPosted = () => requests.filter((r) => r.method === 'POST' && r.url === '/api/v1/runs')

  const keyFetched = () => requests.some((r) => r.method === 'GET' && r.url === '/api/v1/launch-key')

  it('waits for provider status before a valid signed bookmarklet starts', async () => {
    let release!: (response: Response) => void
    serve({
      providerStatus: () =>
        new Promise<Response>((resolve) => {
          release = resolve
        }),
    })
    renderNewTask('/new?skill=deploy&ref=hello&auto=1&key=k-real')

    await waitFor(() =>
      expect(requests.some((request) => request.url === '/api/v1/providers/status')).toBe(true),
    )
    expect(keyFetched()).toBe(false)
    expect(runsPosted()).toHaveLength(0)

    release(
      new Response(JSON.stringify(PROVIDERS_CONNECTED), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    )
    await waitFor(() => expect(screen.queryByTestId('elsewhere')).not.toBeNull())
    expect(runsPosted()).toHaveLength(1)
  })

  it('waits for project config, then keeps an untouched project-default runner implicit', async () => {
    const delayedConfig = deferredJson<ConfigResponse>()
    const delayedProviders = deferredJson<ProviderStatusResponse>()
    serve({
      health: { ...HEALTH, defaultRunner: 'codex' },
      config: delayedConfig.fetch,
      providerStatus: delayedProviders.fetch,
    })
    const { client } = renderNewTask('/new?skill=deploy&ref=hello&auto=1&key=k-real')

    await waitFor(() => {
      expect(requests.some((request) => request.url === '/api/v1/config')).toBe(true)
      expect(requests.some((request) => request.url === '/api/v1/providers/status')).toBe(true)
    })
    await act(async () => {
      delayedProviders.release(PROVIDERS_CONNECTED)
      await Promise.resolve()
    })
    await waitFor(() =>
      expect(client.getQueryState(workspaceQueryKeys.providerStatus)?.status).toBe('success'),
    )
    expect(keyFetched()).toBe(false)
    expect(runsPosted()).toHaveLength(0)

    delayedConfig.release(CONFIG)
    await waitFor(() => expect(screen.queryByTestId('elsewhere')).not.toBeNull())
    expect(runsPosted().map((request) => request.body)).toEqual([
      {
        task: 'hello',
        steps: [{ id: 'task', name: 'deploy', skill: 'deploy', prompt: '{{task}}' }],
      },
    ])
  })

  it('waits for project config and keeps the form when that default is unavailable', async () => {
    const delayedConfig = deferredJson<ConfigResponse>()
    const delayedProviders = deferredJson<ProviderStatusResponse>()
    serve({ config: delayedConfig.fetch, providerStatus: delayedProviders.fetch })
    const { client } = renderNewTask('/new?skill=deploy&ref=hello&auto=1&key=k-real')

    await waitFor(() => {
      expect(requests.some((request) => request.url === '/api/v1/config')).toBe(true)
      expect(requests.some((request) => request.url === '/api/v1/providers/status')).toBe(true)
    })
    await act(async () => {
      delayedProviders.release(PROVIDERS_CONNECTED)
      await Promise.resolve()
    })
    await waitFor(() =>
      expect(client.getQueryState(workspaceQueryKeys.providerStatus)?.status).toBe('success'),
    )
    expect(keyFetched()).toBe(false)
    expect(runsPosted()).toHaveLength(0)

    delayedConfig.release({ ...CONFIG, defaultRunner: 'codex' })
    await waitFor(() => expect(textarea().value).toBe('hello'))
    expect(runsPosted()).toHaveLength(0)
    expect(screen.queryByTestId('elsewhere')).toBeNull()
  })

  it('valid key + auto=1 + skill/ref → starts unattended with the exact legacy body, then the thread', async () => {
    serve()
    renderNewTask('/new?skill=deploy&ref=hello&auto=1&key=k-real')
    await waitFor(() => expect(screen.queryByTestId('elsewhere')).not.toBeNull())

    expect(keyFetched()).toBe(true)
    expect(runsPosted().map((r) => r.body)).toEqual([
      { task: 'hello', steps: [{ id: 'task', name: 'deploy', skill: 'deploy', prompt: '{{task}}' }] },
    ])
    expect(location()).toBe('/tasks/r1')
    expect(requests.some((r) => r.method === 'PUT' && r.url === '/api/v1/ui-state')).toBe(false)
  })

  it('keeps the prefilled composer when the saved server default is disconnected', async () => {
    serve({
      providerStatus: {
        providers: [
          { provider: 'claude', status: 'disconnected', enabled: true },
          { provider: 'codex', status: 'connected', enabled: true },
          { provider: 'opencode', status: 'not-installed', enabled: true },
          { provider: 'cursor', status: 'not-installed', enabled: true },
        ],
      },
    })
    renderNewTask('/new?skill=deploy&ref=hello&auto=1&key=k-real')
    await waitFor(() => expect(textarea().value).toBe('hello'))

    expect(runsPosted()).toHaveLength(0)
    expect(screen.queryByTestId('elsewhere')).toBeNull()
  })

  it('keeps the prefilled composer when the saved server default is disabled', async () => {
    serve({
      config: { defaultRunner: 'claude' },
      providerStatus: {
        providers: [
          { provider: 'claude', status: 'connected', enabled: false },
          { provider: 'codex', status: 'connected', enabled: true },
          { provider: 'opencode', status: 'not-installed', enabled: true },
          { provider: 'cursor', status: 'not-installed', enabled: true },
        ],
      },
    })
    renderNewTask('/new?skill=deploy&ref=hello&auto=1&key=k-real')
    await waitFor(() => expect(textarea().value).toBe('hello'))

    expect(runsPosted()).toHaveLength(0)
    expect(screen.queryByTestId('elsewhere')).toBeNull()
  })

  it('keeps the prefilled composer disabled and does not POST when none are connected', async () => {
    serve({ providerStatus: PROVIDERS_NONE })
    renderNewTask('/new?skill=deploy&ref=hello&auto=1&key=k-real')

    await waitFor(() =>
      expect(textarea().placeholder).toBe('Connect an agent provider before starting a task.'),
    )
    expect(textarea().value).toBe('hello')
    expect(runsPosted()).toHaveLength(0)
    expect(screen.getByRole('link', { name: 'Configure providers' })).toBeTruthy()
  })
})
