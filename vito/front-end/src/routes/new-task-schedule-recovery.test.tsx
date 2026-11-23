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
    await openScheduleMenu()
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
      await openScheduleMenu()
      await waitFor(() => expect((screen.getByLabelText('After usage limit resets') as HTMLInputElement).disabled).toBe(false))
      fireEvent.click(screen.getByLabelText('After usage limit resets'))
    }
    if (change === 'settings') {
      fireEvent.change(textarea(), { target: { value: 'Changed task' } })
      await pickPill('mode-pill', 'autonomous')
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
  await openScheduleMenu()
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


describe('the composer asks one question (design Proposal 5)', () => {
  const row = () => document.querySelector('[data-slot="composer-controls"]') as HTMLElement
  const rowSlots = () => [...row().querySelectorAll('[data-slot]')].map((el) => el.getAttribute('data-slot'))

  it('renders the prompt, three value pills, Options and Start — nothing else, on ONE row', async () => {
    serve()
    renderNewTask()
    await pillReady()
    expect(row().querySelector('[data-slot="project-chip"]')?.textContent).toBe('repo · from main')
    expect(row().querySelector('[data-slot="source-pill"]')).not.toBeNull()
    expect(row().querySelector('[data-slot="engine-pill"] [data-slot="model-pill"]')).not.toBeNull()
    const trigger = row().querySelector('[data-slot="composer-options-trigger"]') as HTMLElement
    expect(trigger).not.toBeNull()
    const start = screen.getByRole('button', { name: 'Start task' })
    expect(row().contains(start)).toBe(true)
    expect(document.querySelector('[data-slot="composer-controls-end"]')?.contains(trigger)).toBe(true)
    expect(document.querySelector('[data-slot="composer-controls-end"]')?.contains(start)).toBe(true)
    expect(document.querySelector('[data-slot="composer-footer-start"]')?.className).toBe('contents')
    expect(row().querySelector('[data-slot="engine-pill"]')?.className).toContain('min-w-0')
    expect(row().querySelector('[data-slot="model-pill"]')?.className).toContain('max-w-[18rem]')
    for (const slot of ['variants-pill', 'effort-pill', 'base-pill', 'isolation-pill', 'mode-pill', 'generate-followups-toggle', 'start-time-trigger', 'runner-pill']) {
      expect(rowSlots()).not.toContain(slot)
    }
    expect(document.querySelector('[data-slot="composer-send-hint"]')?.textContent).toBe('↵')
    expect(start.textContent).toBe('Start')
  })

  it('a long model id truncates in the pill and keeps its full name on hover', async () => {
    const long = 'open-mercato-gateway/qwen/qwen3.8-27b-instruct-2507'
    serve({ config: { ...CONFIG, defaultModels: { claude: long } } })
    renderNewTask()
    await pillReady()
    const pill = row().querySelector('[data-slot="model-pill"]') as HTMLElement
    expect(pill.textContent).toBe(`claude · ${long}`)
    expect(pill.getAttribute('title')).toBe(long)
    expect(pill.querySelector('span')?.className).toContain('truncate')
  })

  it('Options is a popover that exposes every former pill\'s picker in a labelled row', async () => {
    serve({ health: HEALTH_MULTI, providerStatus: PROVIDERS_MULTI })
    renderNewTask()
    await pillReady()
    const panel = await openOptions()
    expect(panel.getAttribute('role')).toBe('dialog')
    await waitFor(() => expect(panel.getAttribute('data-side')).toBe('bottom'))
    expect(panel.getAttribute('data-align')).toBe('start')
    expect(panel.querySelector('[data-slot="composer-options-eyebrow"]')?.textContent).toBe('Options · remembered for repo')
    const rowOf = (id: string) => panel.querySelector(`[data-option="${id}"]`) as HTMLElement | null
    expect(rowOf('source')?.querySelector('[data-slot="source-pill"]')).not.toBeNull()
    expect(rowOf('variants')?.querySelector('[data-slot="variants-pill"]')).not.toBeNull()
    expect(rowOf('engine')?.querySelector('[data-slot="runner-pill"]')).not.toBeNull()
    expect(rowOf('engine')?.querySelector('[data-slot="model-pill"]')).not.toBeNull()
    expect(rowOf('isolation')?.querySelector('[data-slot="isolation-pill"]')).not.toBeNull()
    expect(rowOf('mode')?.querySelector('[data-slot="mode-pill"]')).not.toBeNull()
    expect(rowOf('followups')?.querySelector('[data-slot="generate-followups-toggle"]')).not.toBeNull()
    expect(rowOf('base')?.querySelector('[data-slot="base-pill"]')).not.toBeNull()
    expect(rowOf('start')?.querySelector('[data-slot="start-time-trigger"]')).not.toBeNull()
    expect(screen.getByRole('button', { name: 'Reset to defaults' })).toBeTruthy()
    expect([...panel.querySelectorAll('[data-option] > span:first-child')].map((el) => el.textContent)).toEqual([
      'Skill · workflow', 'Variants', 'Agent · model', 'Isolation', 'Mode', 'Follow-ups', 'Base branch', 'Start',
    ])
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    await waitFor(() => expect(optionsPanel()).toBeNull())
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Options' }))
  })

  it('pills show the value only; a label stays only where the value alone is ambiguous', async () => {
    serve({ health: HEALTH_MULTI, providerStatus: PROVIDERS_MULTI, repo: { ...REPO, baseBranch: 'develop' } })
    renderNewTask()
    await pillReady()
    expect(row().querySelector('[data-slot="runner-pill"]')?.textContent).toBe('claude')
    expect(row().querySelector('[data-slot="model-pill"]')?.textContent).toBe('auto')
    await openOptions()
    expect(document.querySelector('[data-slot="base-pill"]')?.textContent).toBe('develop')
    expect(isolationPill()?.textContent).toBe('worktree')
    expect(modePill()?.textContent).toBe('supervised')
    expect(document.querySelector('[data-slot="variants-pill"]')?.textContent).toBe('×1')
    expect(document.querySelector('[data-slot="start-time-trigger"]')?.textContent).toBe('now')
    fireEvent.pointerDown(inPanel('Model'))
    const opus = (await screen.findAllByRole('menuitemradio')).find((o) => o.textContent?.includes('opus'))
    fireEvent.click(opus as HTMLElement)
    await waitFor(() => expect(document.querySelector('[data-slot="effort-pill"]')?.textContent).toBe('default'))
  })

  it('a single-backend host folds the agent into the model pill: one `agent · model` value', async () => {
    serve()
    renderNewTask()
    await pillReady()
    expect(row().querySelector('[data-slot="runner-pill"]')).toBeNull()
    expect(row().querySelector('[data-slot="model-pill"]')?.textContent).toBe('claude · auto')
  })

  it('Reset to defaults puts every remembered option back and keeps the prompt', async () => {
    serve()
    renderNewTask()
    await pillReady()
    fireEvent.change(textarea(), { target: { value: 'keep me' } })
    await openOptions()
    await pickPill('variants-pill', '×2')
    await pickPill('mode-pill', 'autonomous')
    await waitFor(() => expect(readDraft()).toMatchObject({ variants: 2, autonomous: true }))
    fireEvent.click(screen.getByRole('button', { name: 'Reset to defaults' }))
    await waitFor(() => expect(document.querySelector('[data-slot="variants-pill"]')?.textContent).toBe('×1'))
    expect(modePill()?.textContent).toBe('supervised')
    expect(readDraft()).toMatchObject({ text: 'keep me', variants: 1, autonomous: null, source: null })
    expect(textarea().value).toBe('keep me')
  })

  it('the Options rows are the remembered defaults: a pick survives leaving and coming back', async () => {
    serve()
    renderNewTask()
    await pillReady()
    await openOptions()
    await pickPill('isolation-pill', 'in place')
    await pickPill('mode-pill', 'autonomous')
    await pickPill('variants-pill', '×3')
    cleanup()

    renderNewTask()
    await pillReady()
    await openOptions()
    expect(document.querySelector('[data-slot="variants-pill"]')?.textContent).toBe('×3 variants')
    expect(modePill()?.textContent).toBe('autonomous')
    expect(isolationPill()?.textContent).toBe('worktree')
    expect(isolationPill()?.disabled).toBe(true)
    expect(readDraft()).toMatchObject({ variants: 3, worktree: false, autonomous: true })
  })
})

describe('carried-over options are visible without opening Options', () => {
  const summary = () => document.querySelector('[data-slot="composer-options-summary"]') as HTMLElement | null
  const trigger = () => document.querySelector('[data-slot="composer-options-trigger"]') as HTMLElement

  it('a fresh composer shows no summary and no marker — defaults stay hidden', async () => {
    serve()
    renderNewTask()
    await pillReady()
    expect(summary()).toBeNull()
    expect(trigger().hasAttribute('data-modified')).toBe(false)
    expect(document.querySelector('[data-slot="composer-options-marker"]')).toBeNull()
  })

  it('last task\'s ×3 and autonomous show beside Options, which wears a marker; a click opens the panel', async () => {
    writeDraft({ ...readDraft(), variants: 3, autonomous: true })
    serve()
    renderNewTask()
    await pillReady()
    await waitFor(() => expect(summary()?.textContent).toBe('×3 variants·autonomous'))
    expect(trigger().hasAttribute('data-modified')).toBe(true)
    expect(trigger().querySelector('[data-slot="composer-options-marker"]')).not.toBeNull()
    expect(document.querySelector('[data-slot="run-mode-note"]')?.textContent).toBe(
      'Runs 3 competing variants on their own, each in its own worktree — pick the diff you keep.',
    )
    expect(optionsPanel()).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '×3 variants — change in Options' }))
    await waitFor(() => expect(optionsPanel()).not.toBeNull())
  })

  it('the interactive-skill hint shows under the composer with Options closed', async () => {
    draftSource({ source: 'skill', ref: 'om-fix' })
    serve({ skills: [{ ...SKILLS[0]!, interactive: true }, SKILLS[1]!] })
    renderNewTask()
    await pillReady('om-fix')
    expect(optionsPanel()).toBeNull()
    const hint = document.querySelector('[data-slot="interactive-skill-hint"]') as HTMLElement
    expect(hint.textContent).toMatch(/recommends an interactive run in the current checkout/)
    expect(summary()).toBeNull()
  })
})
