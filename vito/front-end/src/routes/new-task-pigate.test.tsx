import { fireEvent, screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { workspaceQueryKeys } from '@/api/queries'
import type {
  HealthResponse,
  Skill,
} from '@open-mercato/cezar-api-client'

import { HEALTH, PROVIDERS_CONNECTED, MODELS_JSON_HINT, PROVIDERS_REFUSED } from './new-task-test-fixtures'
import { installNewTaskHooks, deferredJson, serve, renderNewTask, textarea, sourcePill, pillReady, startTask, postedBody } from './new-task-test-helpers'

installNewTaskHooks()

describe('the pi start gate', () => {
  it('keeps a pending status honest without claiming that pi is missing', async () => {
    let release!: (response: Response) => void
    serve({
      providerStatus: () =>
        new Promise<Response>((resolve) => {
          release = resolve
        }),
    })
    renderNewTask()

    await waitFor(() => expect(sourcePill().textContent).toContain('Skill'))
    expect(textarea().disabled).toBe(true)
    expect(textarea().placeholder).toBe('Checking that pi can start…')
    expect(screen.queryByRole('link', { name: 'Configure providers' })).toBeNull()
    expect(document.body.textContent).not.toContain('pi cannot start')

    release(
      new Response(JSON.stringify(PROVIDERS_CONNECTED), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    )
  })

  it('disables Start and explains why when the steward refuses pi, linking to provider settings', async () => {
    serve({ providerStatus: PROVIDERS_REFUSED })
    renderNewTask('/p/acme/new')

    await waitFor(() => expect(textarea().placeholder).toBe(`pi cannot start: ${MODELS_JSON_HINT}`))
    expect((screen.getByRole('button', { name: 'Start task' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByRole('link', { name: 'Configure providers' }).getAttribute('href')).toBe(
      '/p/acme/settings/agents#providers',
    )
  })

  it('disables submission when the status answer errors', async () => {
    serve({ providerStatusStatus: 404 })
    renderNewTask()

    await waitFor(() => expect(textarea().placeholder).toBe('Could not check whether pi can start.'))
    expect((screen.getByRole('button', { name: 'Start task' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByRole('link', { name: 'Configure providers' }).getAttribute('href')).toBe(
      '/settings/agents#providers',
    )
  })

  it('pi connected is the whole gate: no runner pill, no account pill, Start enabled', async () => {
    serve()
    renderNewTask()
    await pillReady()

    expect(document.querySelector('[data-slot="runner-pill"]')).toBeNull()
    expect(document.querySelector('[data-slot="account-pill"]')).toBeNull()
    fireEvent.change(textarea(), { target: { value: 'Use the only runner there is' } })
    expect((screen.getByRole('button', { name: 'Start task' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('the body names pi even while boot health is still pending — the runner is not a discovery question', async () => {
    const delayedHealth = deferredJson<HealthResponse>()
    serve({ health: delayedHealth.fetch })
    renderNewTask()
    await pillReady()

    fireEvent.change(textarea(), { target: { value: 'Start before health resolves' } })
    await startTask()

    expect((postedBody() as Record<string, unknown>).runner).toBe('pi')
    delayedHealth.release(HEALTH)
  })

  it('a status refresh enables an already-open form without a reload', async () => {
    let current = PROVIDERS_REFUSED
    serve({
      providerStatus: () =>
        Promise.resolve(
          new Response(JSON.stringify(current), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        ),
    })
    const { client } = renderNewTask()
    await waitFor(() => expect(textarea().disabled).toBe(true))

    current = PROVIDERS_CONNECTED
    await client.invalidateQueries({ queryKey: workspaceQueryKeys.providerStatus })
    await waitFor(() => expect(textarea().disabled).toBe(false))
  })
})
