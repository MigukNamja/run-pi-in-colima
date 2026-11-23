import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { installNewTaskHooks, serve, renderNewTask, textarea, sourcePill, location, draftSource, pillReady, startTask, postedBody } from './new-task-test-helpers'

installNewTaskHooks()

describe('clearing the picked skill or workflow', () => {
  const clearButton = () => document.querySelector<HTMLButtonElement>('[data-slot="source-pill-clear"]')
  const openMenu = async () => {
    fireEvent.click(sourcePill())
    await screen.findByPlaceholderText('search skills & workflows…')
  }
  const option = (kind: string, ref?: string) =>
    document.querySelector<HTMLElement>(
      ref === undefined
        ? `[data-slot="source-option"][data-source-kind="${kind}"]`
        : `[data-slot="source-option"][data-source-kind="${kind}"][data-source-ref="${ref}"]`,
    )

  it('the ✕ clears in one click, without opening the menu', async () => {
    draftSource({ source: 'skill', ref: 'om-fix' })
    serve()
    renderNewTask()
    await pillReady('om-fix')

    expect(clearButton()?.getAttribute('aria-label')).toBe('Clear the skill om-fix')
    fireEvent.click(clearButton()!)

    await waitFor(() => expect(sourcePill().getAttribute('data-source-kind')).toBe('none'))
    expect(screen.queryByPlaceholderText('search skills & workflows…')).toBeNull()
    fireEvent.change(textarea(), { target: { value: 'Ship it plain' } })
    await startTask()
    expect(postedBody()).toEqual({ task: 'Ship it plain', workflow: 'quick-task' })
  })

  it('offers no ✕ while nothing is picked — there is nothing to clear', async () => {
    serve()
    renderNewTask()
    await pillReady()
    expect(clearButton()).toBeNull()
  })

  it('Backspace on the focused pill clears it, like a token in a tag field', async () => {
    draftSource({ source: 'workflow', ref: 'fix-and-verify' })
    serve()
    renderNewTask()
    await pillReady('fix-and-verify')

    fireEvent.keyDown(sourcePill(), { key: 'Backspace' })
    await waitFor(() => expect(sourcePill().getAttribute('data-source-kind')).toBe('none'))
  })

  it('leaves the pill alone on ⌘/Ctrl+Backspace — that is a text gesture, not a picker one', async () => {
    draftSource({ source: 'skill', ref: 'om-fix' })
    serve()
    renderNewTask()
    await pillReady('om-fix')

    fireEvent.keyDown(sourcePill(), { key: 'Backspace', metaKey: true })
    expect(sourcePill().getAttribute('data-source-kind')).toBe('skill')
  })

  it('picking the SELECTED row again clears it — for a skill and for a workflow', async () => {
    draftSource({ source: 'skill', ref: 'om-fix' })
    serve()
    renderNewTask()
    await pillReady('om-fix')

    await openMenu()
    fireEvent.click(option('skill', 'om-fix')!)
    await waitFor(() => expect(sourcePill().getAttribute('data-source-kind')).toBe('none'))

    await openMenu()
    fireEvent.click(option('workflow', 'fix-and-verify')!)
    await waitFor(() => expect(sourcePill().textContent).toContain('fix-and-verify'))
    await openMenu()
    fireEvent.click(option('workflow', 'fix-and-verify')!)
    await waitFor(() => expect(sourcePill().getAttribute('data-source-kind')).toBe('none'))
  })

  it('the "No skill" row clears the picker, and answers to a search for quick-task', async () => {
    draftSource({ source: 'skill', ref: 'om-fix' })
    serve()
    renderNewTask()
    await pillReady('om-fix')

    await openMenu()
    const input = screen.getByPlaceholderText('search skills & workflows…')
    fireEvent.change(input, { target: { value: 'quick' } })
    await waitFor(() => {
      const visible = [...document.querySelectorAll('[data-slot="source-option"]')]
      expect(visible.map((o) => o.getAttribute('data-source-kind'))).toEqual(['none'])
    })

    fireEvent.click(option('none')!)
    await waitFor(() => expect(sourcePill().getAttribute('data-source-kind')).toBe('none'))
  })

  it('a cleared pill stays cleared for the NEXT task, and the started one is not remembered', async () => {
    draftSource({ source: 'skill', ref: 'om-fix' })
    serve({ createRun: { id: 'run-2' } })
    renderNewTask()
    await pillReady('om-fix')
    fireEvent.change(textarea(), { target: { value: 'Fix it with the skill' } })
    await startTask()
    await waitFor(() => expect(location()).toBe('/tasks/run-2'))

    cleanup()
    serve()
    renderNewTask()
    await pillReady()
    expect(sourcePill().getAttribute('data-source-kind')).toBe('none')
  })
})

describe('provider authentication gate', () => {
  it('keeps a pending status honest without claiming that providers are missing', async () => {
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
    expect(textarea().placeholder).toBe('Checking agent providers…')
    expect(screen.queryByRole('link', { name: 'Configure providers' })).toBeNull()
    expect(document.body.textContent).not.toContain('Connect an agent provider')

    release(
      new Response(JSON.stringify(PROVIDERS_CONNECTED), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    )
  })

  it('disables Start and links to project-aware provider settings when none connect', async () => {
    serve({ providerStatus: PROVIDERS_NONE })
    renderNewTask('/p/acme/new')

    await waitFor(() =>
      expect(textarea().placeholder).toBe('Connect an agent provider before starting a task.'),
    )
    expect((screen.getByRole('button', { name: 'Start task' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByRole('link', { name: 'Configure providers' }).getAttribute('href')).toBe(
      '/p/acme/settings/agents#providers',
    )
  })

  it('disables submission with verification-failed copy and setup guidance on a status error', async () => {
    serve({ providerStatus: { providers: [] }, providerStatusStatus: 404 })
    renderNewTask()

    await waitFor(() =>
      expect(textarea().placeholder).toBe('Provider authentication could not be verified.'),
    )
    expect((screen.getByRole('button', { name: 'Start task' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByRole('link', { name: 'Configure providers' }).getAttribute('href')).toBe(
      '/settings/agents#providers',
    )
  })

  it('one connected provider suppresses the runner pill but leaves submission enabled', async () => {
    serve({
      health: { ...HEALTH_MULTI, defaultRunner: 'codex' },
      providerStatus: {
        providers: [
          { provider: 'claude', status: 'disconnected', enabled: true },
          { provider: 'codex', status: 'connected', enabled: true },
          { provider: 'opencode', status: 'not-installed', enabled: true },
          { provider: 'cursor', status: 'not-installed', enabled: true },
        ],
      },
    })
    renderNewTask()
    await pillReady()

    expect(document.querySelector('[data-slot="runner-pill"]')).toBeNull()
    fireEvent.change(textarea(), { target: { value: 'Use the only connected provider' } })
    expect((screen.getByRole('button', { name: 'Start task' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('can safely omit the runner while boot health is pending because project config is authoritative', async () => {
    const delayedHealth = deferredJson<HealthResponse>()
    serve({ health: delayedHealth.fetch })
    renderNewTask()
    await pillReady()

    fireEvent.change(textarea(), { target: { value: 'Start before health resolves' } })
    await startTask()

    expect((postedBody() as Record<string, unknown>).runner).toBeUndefined()
    delayedHealth.release(HEALTH)
  })

  it('posts an explicit connected fallback when the configured default is disconnected', async () => {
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
    renderNewTask()
    await pillReady()
    fireEvent.change(textarea(), { target: { value: 'Fall back safely' } })
    await startTask()

    expect((postedBody() as Record<string, unknown>).runner).toBe('codex')
  })

  it('stays enabled when one provider is connected and another status is unknown', async () => {
    serve({
      providerStatus: {
        providers: [
          { provider: 'claude', status: 'unknown', enabled: true },
          { provider: 'codex', status: 'connected', enabled: true },
          { provider: 'opencode', status: 'not-installed', enabled: true },
          { provider: 'cursor', status: 'not-installed', enabled: true },
        ],
      },
    })
    renderNewTask()
    await pillReady()
    fireEvent.change(textarea(), { target: { value: 'Known-good provider wins' } })
    await startTask()

    expect((postedBody() as Record<string, unknown>).runner).toBe('codex')
  })

  it('a status refresh enables an already-open form without a reload', async () => {
    let current = PROVIDERS_NONE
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
    await waitFor(() =>
      expect(textarea().placeholder).toBe('Connect an agent provider before starting a task.'),
    )

    current = PROVIDERS_CONNECTED
    await client.invalidateQueries({ queryKey: workspaceQueryKeys.providerStatus })
    await waitFor(() => expect(textarea().disabled).toBe(false))
  })
})
