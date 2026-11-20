import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'


import { readDraft } from './new-task-draft'
import { HEALTH } from './new-task-test-fixtures'
import { installNewTaskHooks, requests, serve, renderNewTask, textarea, location, pillReady, startTask, postedBody } from './new-task-test-helpers'

installNewTaskHooks()

describe('lost schedule response recovery', () => {
  it.each(['preview', 'settings', 'now', 'remount', 'retry-error', 'server-error', 'disabled-replay'])('replays only the frozen creation after changing %s', async (change) => {
    let revision = 'r1'
    serve({ health: { ...HEALTH, capabilities: { ...HEALTH.capabilities, automations: true } },
      deferredPreview: async () => new Response(JSON.stringify({ available: true, notBefore: '2099-01-01T09:00:00Z', timeZone: 'UTC', previewRevision: revision }), { status: 200 }),
    })
    const originalFetch = globalThis.fetch
    const accepted = new Map<string, unknown>()
    let loseResponse = true
    let disabledReplay = change === 'disabled-replay'
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await originalFetch(input, init)
      if (String(input).endsWith('/deferred-start')) {
        if (!loseResponse && disabledReplay) {
          disabledReplay = false
          return new Response(JSON.stringify({ error: 'Automations are off — this cockpit was started with CEZ_AUTOMATIONS=0' }), { status: 409 })
        }
        const body = JSON.parse(String(init?.body))
        accepted.set(body.idempotencyKey, body)
        if (loseResponse) {
          loseResponse = false
          await new Promise(resolve => setTimeout(resolve, 20))
          if (change === 'server-error') return new Response(JSON.stringify({ error: 'Failed after persistence' }), { status: 409 })
          throw new Error('Accepted, but response lost')
        }
      }
      return response
    })
    renderNewTask()
    await pillReady()
    fireEvent.change(textarea(), { target: { value: 'Original task' } })
    fireEvent.click(screen.getByRole('button', { name: 'Choose task start time' }))
    await waitFor(() => expect((screen.getByLabelText('After usage limit resets') as HTMLInputElement).disabled).toBe(false))
    fireEvent.click(screen.getByLabelText('After usage limit resets'))
    await waitFor(() => expect((screen.getByRole('button', { name: 'Schedule task' }) as HTMLButtonElement).disabled).toBe(false), { timeout: 3000 })
    fireEvent.click(screen.getByRole('button', { name: 'Schedule task' }))
    await screen.findByRole('button', { name: 'Recover original schedule' })
    await waitFor(() => expect(textarea().value).toBe('Original task'))
    revision = 'r2'
    if (change === 'remount') {
      cleanup()
      renderNewTask()
      await pillReady()
      await screen.findByRole('button', { name: 'Recover original schedule' })
      fireEvent.click(screen.getByRole('button', { name: 'Choose task start time' }))
      await waitFor(() => expect((screen.getByLabelText('After usage limit resets') as HTMLInputElement).disabled).toBe(false))
      fireEvent.click(screen.getByLabelText('After usage limit resets'))
    }
    if (change === 'settings') {
      fireEvent.change(textarea(), { target: { value: 'Changed task' } })
      fireEvent.click(document.querySelector('[data-slot="autonomous-toggle"]')!)
    }
    if (change === 'now') fireEvent.click(screen.getByLabelText('Now', { selector: 'input' }))
    else {
      if (change !== 'settings' && change !== 'remount') fireEvent.click(await screen.findByRole('button', { name: 'Refresh' }))
      await waitFor(() => expect(requests.filter(r => r.url.endsWith('/preview')).length).toBe(2), { timeout: 3000 })
    }
    expect((screen.getByRole('button', { name: change === 'now' ? 'Start task' : 'Schedule task' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.keyDown(textarea(), { key: 'Enter', ctrlKey: true })
    expect(requests.filter(r => r.url.endsWith('/deferred-start'))).toHaveLength(1)
    if (change === 'retry-error' || change === 'disabled-replay') {
      loseResponse = change === 'retry-error'
      fireEvent.click(screen.getByRole('button', { name: 'Recover original schedule' }))
      await screen.findByRole('button', { name: 'Recover original schedule' })
      expect((screen.getByRole('button', { name: 'Schedule task' }) as HTMLButtonElement).disabled).toBe(true)
    }
    fireEvent.click(screen.getByRole('button', { name: 'Recover original schedule' }))
    await waitFor(() => expect(location()).toBe('/'))
    const bodies = requests.filter(r => r.url.endsWith('/deferred-start')).map(r => r.body)
    expect(bodies).toHaveLength(change === 'retry-error' || change === 'disabled-replay' ? 3 : 2)
    for (const body of bodies) expect(body).toEqual(bodies[0])
    if (change === 'settings') expect(readDraft().text).toBe('Changed task')
    expect(accepted.size).toBe(1)
    expect(postedBody()).toBeUndefined()
  })
})

it.each([
  [400, 'Choose a future date and time in the server time zone.'],
  [409, 'Settings or reset time changed. Check the preview again.'],
  [409, 'Automations are off — this cockpit was started with CEZ_AUTOMATIONS=0'],
])('preserves deferred intent after definite %s rejection: %s', async (status, error) => {
  serve({ health: { ...HEALTH, capabilities: { ...HEALTH.capabilities, automations: true } },
    deferredPreview: async () => new Response(JSON.stringify({ available: true, notBefore: '2099-01-01T09:00:00Z', timeZone: 'UTC', previewRevision: 'r1' }), { status: 200 }),
  })
  const originalFetch = globalThis.fetch
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await originalFetch(input, init)
    return String(input).endsWith('/deferred-start')
      ? new Response(JSON.stringify({ error }), { status })
      : response
  })
  renderNewTask()
  await pillReady()
  fireEvent.change(textarea(), { target: { value: 'Rejected task' } })
  fireEvent.click(screen.getByRole('button', { name: 'Choose task start time' }))
  fireEvent.click(screen.getByLabelText('Pick date & time'))
  fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2099-01-01' } })
  await waitFor(() => expect((screen.getByRole('button', { name: 'Schedule task' }) as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(screen.getByRole('button', { name: 'Schedule task' }))
  await waitFor(() => expect(textarea().value).toBe('Rejected task'))
  expect((screen.getByRole('button', { name: 'Schedule task' }) as HTMLButtonElement).disabled).toBe(true)
  expect(screen.queryByText(/Earliest start:/)).toBeNull()
  expect((screen.getByLabelText('Date') as HTMLInputElement).value).toBe('2099-01-01')
  expect(screen.queryByRole('button', { name: 'Recover original schedule' })).toBeNull()
  expect(sessionStorage.getItem('cez-pending-schedule:default')).toBeNull()
  fireEvent.keyDown(textarea(), { key: 'Enter', ctrlKey: true })
  expect(postedBody()).toBeUndefined()
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  await waitFor(() => expect((screen.getByRole('button', { name: 'Schedule task' }) as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(screen.getByLabelText('Now', { selector: 'input' }))
  fireEvent.change(textarea(), { target: { value: 'Corrected task' } })
  await startTask()
  expect(postedBody()).toMatchObject({ task: 'Corrected task' })
})

it('restores a frozen schedule from tab storage before a bookmarklet can start another task', async () => {
  const frozen = {
    task: { task: 'Original task', workflow: 'quick-task', runner: 'claude', variants: 3 },
    start: { kind: 'usage-reset' },
    previewRevision: 'original-revision',
    idempotencyKey: 'b76aee2a-0067-4410-bfd1-67096e0e6a14',
  }
  sessionStorage.setItem('cez-pending-schedule:default', JSON.stringify(frozen))
  serve()
  renderNewTask('/new?skill=om-fix&ref=123&auto=1&key=k-real')
  await screen.findByRole('button', { name: 'Recover original schedule' })
  await pillReady('om-fix')
  expect(postedBody()).toBeUndefined()
  fireEvent.click(screen.getByRole('button', { name: 'Recover original schedule' }))
  await waitFor(() => expect(location()).toBe('/'))
  expect(requests.find(r => r.url.endsWith('/deferred-start'))?.body).toEqual(frozen)
  expect(sessionStorage.getItem('cez-pending-schedule:default')).toBeNull()
  expect(postedBody()).toBeUndefined()
})

it.each(['launched', 'cancelled'] as const)('recovers a terminal %s result without creating another task', async outcome => {
  const frozen = {
    task: { task: 'Original task', workflow: 'quick-task', runner: 'claude' },
    start: { kind: 'usage-reset' }, previewRevision: 'original-revision',
    idempotencyKey: 'b76aee2a-0067-4410-bfd1-67096e0e6a14',
  }
  sessionStorage.setItem('cez-pending-schedule:default', JSON.stringify(frozen))
  serve()
  const originalFetch = globalThis.fetch
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await originalFetch(input, init)
    if (String(input).endsWith('/deferred-start')) return new Response(JSON.stringify({ scheduled: {
      id: 'original', requestDigest: 'x', outcome, runIds: outcome === 'launched' ? ['started-run'] : [],
    } }), { status: 201 })
    return response
  })
  renderNewTask()
  await screen.findByRole('button', { name: 'Recover original schedule' })
  fireEvent.click(screen.getByRole('button', { name: 'Recover original schedule' }))
  await waitFor(() => expect(location()).toBe(outcome === 'launched' ? '/tasks/started-run' : '/'))
  expect(sessionStorage.getItem('cez-pending-schedule:default')).toBeNull()
  expect(requests.filter(r => r.url.endsWith('/deferred-start'))).toHaveLength(1)
  expect(postedBody()).toBeUndefined()
})
