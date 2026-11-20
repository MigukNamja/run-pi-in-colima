import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import type { ProviderStatusResponse } from '@open-mercato/cezar-api-client'

import { readFollowupSelection } from './hand-to-agent-draft'
import { PROVIDERS_MULTI, PROVIDERS_NONE } from './github-test-fixtures'
import { MULTI_BACKEND, SINGLE_BACKEND, health, jsonResponse, stubFetch } from './github-test-harness'
import { installGithubHooks, openDetail, postedRun, promptField, promptValue, rows } from './github-test-ui'

installGithubHooks()

describe('the hand-to-agent backend pills (#401)', () => {
  /**
   * Remembering gave the pick a lifetime beyond the host that justified it — the same problem
   * `github.tsx` already solves for a workflow the server no longer knows. It is not theoretical:
   * cockpits for different repos share one `localhost:<port>` origin and therefore this
   * localStorage key, so a pick can arrive from a repo where it was perfectly valid.
   */
  it('drops a remembered runner this host cannot honour instead of posting it (#906)', async () => {
    localStorage.setItem('cez-followup-selection', '{"runner":"codex","model":null}')
    const sent = stubFetch({
      'GET /api/v1/health': SINGLE_BACKEND,
      'GET /api/v1/config': () => jsonResponse({ defaultRunner: 'claude', defaultModels: {} }),
    })
    await openDetail()

    await waitFor(() => expect(document.querySelector('[data-slot="model-pill"]')).not.toBeNull())
    expect(document.querySelector('[data-slot="runner-pill"]')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /Run agent on this issue/ }))
    await waitFor(() => expect(postedRun(sent)).toBeDefined())
    expect(postedRun(sent)).not.toHaveProperty('runner')
    await waitFor(() => expect(readFollowupSelection().runner).toBeNull())
  })

  it('drops a remembered model that belongs to a different backend (#906)', async () => {
    localStorage.setItem('cez-followup-selection', '{"runner":"codex","model":"opus"}')
    stubFetch({
      'GET /api/v1/health': MULTI_BACKEND,
      'GET /api/v1/providers/status': () => jsonResponse(PROVIDERS_MULTI),
    })
    await openDetail()

    await waitFor(() =>
      expect(document.querySelector('[data-slot="runner-pill"]')?.textContent).toContain('codex'),
    )
    await waitFor(() => expect(readFollowupSelection()).toMatchObject({ runner: 'codex', model: null }))
  })

  /**
   * The other half of that sweep, and the more dangerous one: "no backend is connected" and
   * "provider status has not answered yet" look identical from inside the hook, so a sweep that
   * treats an empty runner list as evidence would clear the pick on every single mount — and,
   * because this surface persists, write the `null` straight back to the store. That destroys the
   * remembered choice permanently and quietly reintroduces #906. An unreachable agent CLI is a
   * degradation path, not a licence to discard user state.
   */
  it('keeps the remembered pick when no provider has answered — absence of status is not absence of a backend (#906)', async () => {
    localStorage.setItem('cez-followup-selection', '{"runner":"codex","model":"opus"}')
    stubFetch({ 'GET /api/v1/providers/status': () => jsonResponse(PROVIDERS_NONE) })
    await openDetail()

    await waitFor(() =>
      expect(
        screen.getByRole<HTMLButtonElement>('button', { name: /Run agent on this issue/ }).disabled,
      ).toBe(true),
    )
    expect(readFollowupSelection()).toMatchObject({ runner: 'codex', model: 'opus' })
  })

  it('disables click and shortcut starts with no connected provider while browsing and editing stay live', async () => {
    const sent = stubFetch({
      'GET /api/v1/providers/status': () => jsonResponse(PROVIDERS_NONE),
    })
    await openDetail('/p/acme/github/issues/142')

    const run = screen.getByRole<HTMLButtonElement>('button', {
      name: /Run agent on this issue/,
    })
    await waitFor(() => expect(run.disabled).toBe(true))
    expect(
      document.querySelector<HTMLButtonElement>('[data-slot="model-pill"]')?.disabled,
    ).toBe(true)
    expect(screen.getByRole('link', { name: 'Configure providers' }).getAttribute('href')).toBe(
      '/p/acme/settings/agents#providers',
    )

    fireEvent.change(promptField(), { target: { value: 'Keep this editable.' } })
    expect(promptValue()).toBe('Keep this editable.')
    fireEvent.click(rows().find((row) => row.dataset.number === '139')!)
    await waitFor(() => expect(promptField().value).toContain('#139'))

    const currentRun = screen.getByRole<HTMLButtonElement>('button', {
      name: /Run agent on this issue/,
    })
    currentRun.removeAttribute('disabled')
    fireEvent.click(currentRun)
    fireEvent.keyDown(promptField(), { key: 'Enter', ctrlKey: true })
    await act(() => Promise.resolve())
    expect(postedRun(sent)).toBeUndefined()
  })

  it('describes provider route failure as failed verification and keeps setup available', async () => {
    stubFetch({
      'GET /api/v1/providers/status': () =>
        jsonResponse({ error: 'provider probe failed' }, 404),
    })
    await openDetail()

    expect(await screen.findByText('Provider authentication could not be verified.')).toBeTruthy()
    expect(document.body.textContent).not.toContain('No agent provider is connected')
    expect(screen.getByRole('link', { name: 'Configure providers' })).toBeTruthy()
  })

  it('explicitly sends a connected fallback that differs from the server default', async () => {
    const sent = stubFetch({
      'GET /api/v1/health': () => jsonResponse(health(['claude'])),
      'GET /api/v1/providers/status': () =>
        jsonResponse({
          providers: [
            { provider: 'claude', status: 'disconnected', enabled: true },
            { provider: 'codex', status: 'connected', enabled: true },
            { provider: 'opencode', status: 'not-installed', enabled: true },
            { provider: 'cursor', status: 'not-installed', enabled: true },
        ],
        } satisfies ProviderStatusResponse),
    })
    await openDetail()

    const run = screen.getByRole<HTMLButtonElement>('button', {
      name: /Run agent on this issue/,
    })
    await waitFor(() => expect(run.disabled).toBe(false))
    expect(document.querySelector('[data-slot="runner-pill"]')).toBeNull()
    fireEvent.click(run)

    await waitFor(() => expect(postedRun(sent)).toBeDefined())
    expect(postedRun(sent)).toMatchObject({ runner: 'codex', workflow: 'quick-task' })
  })

  it('excludes a connected disabled default runner and sends the enabled fallback', async () => {
    const sent = stubFetch({
      'GET /api/v1/health': () => jsonResponse(health(['claude', 'codex'])),
      'GET /api/v1/providers/status': () =>
        jsonResponse({
          providers: [
            { provider: 'claude', status: 'connected', enabled: false },
            { provider: 'codex', status: 'connected', enabled: true },
            { provider: 'opencode', status: 'not-installed', enabled: true },
            { provider: 'cursor', status: 'not-installed', enabled: true },
        ],
        } satisfies ProviderStatusResponse),
    })
    await openDetail()

    const run = screen.getByRole<HTMLButtonElement>('button', {
      name: /Run agent on this issue/,
    })
    await waitFor(() => expect(run.disabled).toBe(false))
    expect(document.querySelector('[data-slot="runner-pill"]')).toBeNull()
    fireEvent.click(run)

    await waitFor(() => expect(postedRun(sent)).toBeDefined())
    expect(postedRun(sent)).toMatchObject({ runner: 'codex', workflow: 'quick-task' })
  })
})
